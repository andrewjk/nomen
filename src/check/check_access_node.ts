import add_error from "../add_error.ts";
import { element_copy_struct } from "../build_common/element_copy.ts";
import { mono_type_name, type_arg_needs_wrapper } from "../build_common/mono_name.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import { call_returns_borrow } from "../build_common/string_return_analysis.ts";
import { structs_named } from "../build_common/structs_named.ts";
import built_in_types, { is_scalar_type } from "../built_in_types.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import { is_block_node } from "../nodes/check_node_type.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import { clone_type as clone_whole_type } from "../nodes/clone_node.ts";
import clone_node from "../nodes/clone_node.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import type OperationNode from "../nodes/OperationNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { element_slot_load, slot_load_primitive } from "./check_declaration_node.ts";
import check_function_call from "./check_function_call.ts";
import check_function_call_node, {
	check_late_method,
	flatten_nested_generic_arg,
	instantiate_generic_type,
	monomorphize,
	specialize_method,
	substitute_param_signature,
	substitute_type,
} from "./check_function_call_node.ts";
import check_node from "./check_node.ts";
import { replace_node } from "./check_operation_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import {
	invalidate_borrows_of,
	receiver_owner_of,
	revert_hoisted_element_borrows,
} from "./utils/borrow.ts";
import { is_box_type } from "./utils/box.ts";
import { case_mono_for_construction } from "./utils/case_enum.ts";
import { reject_unchecked_trait_call } from "./utils/constrained_function.ts";
import { type_arg_blocks_copy } from "./utils/copy_blocking.ts";
import { synthesize_copy_method } from "./utils/copy_synthesis.ts";
import { is_value_copy } from "./utils/copyable_bound.ts";
import { stamp_devirtualized_trait_call } from "./utils/devirtualize.ts";
import { element_copy_accessor, element_copy_advice } from "./utils/element_copy.ts";
import { is_array_element_borrow } from "./utils/element_read_copy.ts";
import { enum_method_name } from "./utils/enum_methods.ts";
import {
	enforce_case_payload_ownership,
	find_mono_enum,
	hoist_case_string_arg_temp,
	monomorphize_enum,
	stamp_in_place_enum_payloads,
} from "./utils/enum_mono.ts";
import eq_guarded_params from "./utils/eq_guard.ts";
import { keep_receiver_first } from "./utils/eval_order.ts";
import { root_and_path_of, verify_field_effects_at_receiver_call } from "./utils/field_effects.ts";
import { expr_to_string } from "./utils/flow_bounds.ts";
import {
	find_function_by_params,
	overload_arg_types,
	is_overloaded,
	mangled_label,
} from "./utils/function_overload.ts";
import { functions_named } from "./utils/functions_named.ts";
import {
	nullable_slot_element,
	unwrap_generic_access,
	wrap_args_for_params,
	unwrapped_array_type,
	wrap_type_arg,
	wrapped_type_arg,
	wrapper_unwraps_to_array,
} from "./utils/generic_arg_wrap.ts";
import { try_check_handler_registration } from "./utils/handlers.ts";
import { hoist_array_temp, is_owned_array_call, ungroup } from "./utils/hoist_array_temp.ts";
import { is_indexable_slot_write, keeps_element_borrows } from "./utils/indexable.ts";
import is_visible from "./utils/is_visible.ts";
import { note_view_field_read } from "./utils/loop_borrows.ts";
import { is_moved } from "./utils/moved_variables.ts";
import { report_dropped_elements, report_dropped_temporary } from "./utils/must_end.ts";
import bind_named_args from "./utils/named_args.ts";
import {
	accessor_context,
	decl_is_builtin_scoped,
	decl_namespace,
	report_not_imported,
	user_type_name,
} from "./utils/namespaces.ts";
import {
	is_class_type,
	is_owning_ref_type,
	is_owning_struct_type_requiring_move,
} from "./utils/ownership.ts";
import { reject_read_only_change } from "./utils/read_only.ts";
import { readonly_field_on_path } from "./utils/readonly_path.ts";
import {
	resolve_declared_enum,
	resolve_declared_struct,
	default as resolve_declared_type,
	resolve_type_arg_names,
} from "./utils/resolve_declared_type.ts";
import { enforce_detach_owns_captures, enforce_root_not_frozen } from "./utils/spawn_region.ts";
import { hoist_viewed_struct } from "./utils/take_owned.ts";
import { is_self_synchronised } from "./utils/task_lends.ts";
import { clone_type } from "./utils/tuple_struct.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import type_has_equality from "./utils/type_has_equality.ts";
import type_has_ordering from "./utils/type_has_ordering.ts";
import type_name from "./utils/type_name.ts";
import value_from_value_node from "./utils/value_from_value_node.ts";
import { struct_has_view_fields, view_fields_invalidated } from "./utils/view_fields.ts";
import { written_type } from "./utils/wrapped_args.ts";
import { WRAPPED } from "./utils/wrapped_args.ts";

export default function check_access_node(node: AccessNode, status: CheckStatus): boolean {
	if (!hoist_branching_target(node, status)) return false;
	// A static call on a generic type (`Array<Rec>.with(…)`): its written
	// type arguments name this scope's declarations, which a same-named
	// type in a sibling function relabels apart (`two_Rec`).
	if (node.target.node_type === "value") {
		for (const arg of (node.target as ValueNode).type_args ?? []) {
			resolve_type_arg_names(arg, status);
		}
	}
	const outer_task = status.started_task;
	if (node.access.node_type === "access_func" && node.access.name === "start") {
		// `Thread(…).start()`, or a nursery's `pool.start(Thread(…))`.
		status.started_task = (node.access as AccessFunctionCallNode).params[0] ?? node.target;
	}
	const { target } = node; // (The check may move a call into a variable.)
	const ok = check_access_node_inner(node, status);
	status.started_task = outer_task;
	if (!node.access) return ok; // (`a.copy()` became `a`.)
	if (ok) report_dropped_temporary(target, status, method_name(node.access));
	if (ok && node.access.node_type === "access_func") {
		const list = type_from_value_node(node.target, status);
		report_dropped_elements(list, node.access.name, status, node.access.start);
	}
	// A `T` read out of a nullable or array type argument's instantiation is
	// its wrapper struct: unwrap it to the real type (generic_arg_wrap.ts).
	if (ok) {
		restore_wrapped_type_args(node);
		unwrap_generic_access(node, status);
	}
	return ok;
}

function method_name(access: BaseNode): string | undefined {
	return access.node_type === "access_func" ? (access as AccessFunctionCallNode).name : undefined;
}

/**
 * A member of a type parameter bound to an array or nullable argument
 * (`a.length` in `func size<A> = (A a, …)` called with an `int[]`): the
 * body holds the wrapper struct (`_Wrap_Arr_int`), so a member the wrapper
 * doesn't have is read off its `value`, the argument as the caller wrote it.
 */
function forward_wrapper_access(node: AccessNode, status: CheckStatus): void {
	const type = type_from_value_node(node.target, status);
	if (!type?.name || type.is_array || type.is_nullable || type.is_ref) return;
	const inner = WRAPPED.get(type.name);
	if (!inner) return;
	const name = (node.access as AccessFieldNode | AccessFunctionCallNode).name;
	const wrapper = structs_named(status.structs, type.name).at(0);
	if (!wrapper || name === "value") return;
	if (wrapper.fields.some((f) => f.name === name)) return;
	if (wrapper.functions.some((f) => f.name === name)) return;
	const value = new AccessFieldNode(node.target.start, "value", clone_type(inner));
	value.generic_unwrap = true;
	node.target = new AccessNode(node.target.start, node.target, value);
}

/**
 * `(match …).to_string()` — an interpolated `try`/`match`, or a `!!` whose
 * call fallback lowers to one: a branching expression is a statement-shaped
 * join, so the access reads it from a `const` temp built ahead of the
 * statement (and destroyed with the statement's other temps).
 */
function hoist_branching_target(node: AccessNode, status: CheckStatus): boolean {
	const target = node.target;
	const branching =
		target.node_type === "match" ||
		target.node_type === "if" ||
		target.node_type === "switch" ||
		(target.node_type === "op" &&
			(target as OperationNode).op === "!!" &&
			!(target as OperationNode).unchecked_ok &&
			makes_call((target as OperationNode).right_value));
	if (!branching) return true;
	const name = `_param_${status.var_name_counter.value++}`;
	const decl = new DeclarationNode(target.start, "private", "const", name, undefined, target);
	if (!check_node(decl, status)) return false;
	status.allocations.push(decl);
	node.target = new ValueNode(target.start, name, decl.type);
	return true;
}

function makes_call(node: BaseNode | undefined): boolean {
	if (!node || typeof node !== "object") return false;
	if (node.node_type === "func") return false;
	if (node.node_type === "func_call" || node.node_type === "access_func") return true;
	return child_nodes(node).some(makes_call);
}

/**
 * A method result typed as an instantiation on a wrapper (`List<T>.copy()`
 * on a `List<string?>` returns `List<_Wrap_string_opt>`) is spelled with the
 * argument the user wrote again: both name the same mono, and the user-facing
 * spelling is what later reads of the value (`b.at(i) ?? "-"`) expect.
 */
function restore_wrapped_type_args(node: AccessNode): void {
	const type = node.access.type;
	// (An element of a named type is spelled as its wrapper from the start.)
	const inner_of = (a: Type): Type | undefined => {
		const inner = !a.is_array && !a.is_nullable ? wrapped_type_arg(a.name) : undefined;
		return inner?.named_type ? undefined : inner;
	};
	if (!type?.type_args?.some(inner_of)) return;
	const restored = clone_type(type);
	restored.type_args = type.type_args.map((a) => {
		const inner = inner_of(a);
		return inner ? clone_type(inner) : a;
	});
	node.access.type = restored;
}

function check_access_node_inner(node: AccessNode, status: CheckStatus): boolean {
	// `root.field` of a partially moved root: the field read is judged here
	// (a moved field is gone), not the root's whole use.
	const field_of_value =
		node.access.node_type === "access_field" && node.target.node_type === "value";
	const saved_access_target = status.access_target;
	if (field_of_value) status.access_target = node.target;
	const chain = status.access_chain;
	const outer = chain?.target === node ? chain.outer : node;
	status.access_chain = { target: node.target, outer };
	const target_ok = check_node(node.target, status);
	status.access_target = saved_access_target;
	status.access_chain = chain;
	if (!target_ok) {
		return false;
	}
	// In a statement of its own, the target's temporaries were attached to the
	// target: they go on the access, ahead of the arguments'.
	if (node.target.allocations?.length && is_block_node(status.stack.at(-1))) {
		status.allocations.push(...(node.target.allocations as DeclarationNode[]));
		node.target.allocations = undefined;
	}
	forward_wrapper_access(node, status);
	if (field_of_value && !node.partial_move) {
		const key = `${(node.target as ValueNode).value}.${(node.access as AccessFieldNode).name}`;
		if (is_moved(key, status)) {
			add_error(status, "use_after_mv", `Variable '${key}' used after mv`, node.start);
			return false;
		}
	}

	const target_type = type_from_value_node(node.target, status);
	if (!target_type.name) {
		add_error(
			status,
			"unknown_target",
			`Unknown target: ${value_from_value_node(node.target)}`,
			node.target.start,
		);
		return false;
	}

	// An enum method call (`shape.area()`) is a call of the free function
	// the method was hoisted to, with the enum as its first argument
	// (utils/enum_methods.ts).
	if (
		node.access.node_type === "access_func" &&
		!target_type.is_array &&
		!target_type.is_nullable &&
		status.enums.some((e) => e.name === target_type.name)
	) {
		const call = node.access as AccessFunctionCallNode;
		const fname = enum_method_name(target_type.name, call.name);
		if (functions_named(status, fname).length > 0) {
			const rewritten = new FunctionCallNode(node.start, fname, undefined, [
				node.target,
				...call.params,
			]);
			Object.assign(node, rewritten);
			Object.setPrototypeOf(node, Object.getPrototypeOf(rewritten));
			return check_node(node, status);
		}
	}

	if (is_value_copy(node, target_type, status)) {
		replace_node(node, node.target);
		return true;
	}

	// Nullable base tracking (FOLLOWUP "Nullable bases are not null-tracked"):
	// a member access through a nullable base that MAY BE NULL is rejected.
	// Plain variable bases go through check_value_node's `is_null` (already
	// handled above by check_node(node.target)); this covers dotted bases —
	// `o.inner.value` (an `Inner?` field) or `box.next.value` (a
	// `Box<Node>?` field) — whose null state is tracked in `null_paths` (a
	// null literal assignment / construction arg, or an `== null` guard) and
	// cleared by `!= null` narrowing. Nullable SCALARS are excluded: reading
	// one (even `.to_string()`) is not a pointer dereference.
	if (
		target_type.is_nullable &&
		!is_nullable_scalar_type(target_type, status) &&
		node.target.node_type !== "value" &&
		// The guarded read of a `?.` hop tolerates the null (its point).
		!status.in_null_chain_guard
	) {
		const base_path = expr_to_string(node.target);
		if (base_path && status.null_paths?.has(base_path)) {
			add_error(
				status,
				"variable_may_be_null",
				`Variable '${base_path}' may be null`,
				node.target.start,
			);
			return false;
		}
	}

	// `Thread(fn(x)).detach()` — the daemon form owns its captures
	// (STRUCT_PLAN_3 N2/R4): a shared class/trait argument to a detached task
	// has no join to bound it (the daemon outlives every scope), so the
	// chained construction's non-`mv` shared-reference arguments are
	// rejected here, at the detach boundary. A construction stored in a
	// variable and detached later is not flow-tracked (recorded gap).
	// MUST run before the mv-struct receiver hoist below — that hoist
	// replaces the construction with a temp value, hiding the ctor node this
	// rule inspects.
	if (
		node.access.node_type === "access_func" &&
		(node.access as AccessFunctionCallNode).name === "detach" &&
		node.target.node_type === "func_call" &&
		((node.target as FunctionCallNode).is_thread_ctor ||
			(node.target as FunctionCallNode).is_fiber_ctor ||
			(node.target as FunctionCallNode).is_awaitable_ctor)
	) {
		enforce_detach_owns_captures(node.target as FunctionCallNode, status);
	}

	// `(a.plus(b)).total()`: the parentheses change nothing about whose the result is.
	const receiver = ungroup(node.target);
	if (
		receiver.node_type === "func_call" ||
		(receiver.node_type === "access" && (receiver as AccessNode).access.node_type === "access_func")
	) {
		node.target = receiver;
	}

	// A call whose result is a mv struct (e.g. `build_norm(units).length`)
	// must not stay inline as the receiver: the returned struct's heap
	// resources (container buffers, class fields) are reclaimed by a
	// variable's scope-exit destroy, and an uncaptured temporary has none —
	// it leaks. Hoist the call into a scoped temp declaration (the same
	// mechanism as hoisted `_param_N` call arguments) so the existing
	// scope-exit cleanup destroys it.
	if (
		(node.target.node_type === "func_call" ||
			(node.target.node_type === "access" &&
				(node.target as AccessNode).access.node_type === "access_func")) &&
		is_owning_struct_type_requiring_move(target_type, status) &&
		// An assignment's left value (`ns.at(0).v = 5`) writes THROUGH the
		// receiver: hoisting it into an owning copy would write the copy
		// (and the temp isn't in scope for the assignment's own lookup).
		!(node.is_assign_lhs && node.target.node_type === "access") &&
		// An element read of a `mv` struct out of an array (`a.at(0).m`,
		// `a.at(0).copy()`) is a borrow of the slot: the chain reads the
		// element in place, with no owning temp to copy it.
		!is_array_element_borrow(node.target, target_type, status) &&
		// A NESTED-array row read (`g.at(0).at(1)` on an mv-element nested
		// array) is a BORROW — the row buffer is owned by the outer array
		// (its recursive walk frees it exactly once), so hoisting it as an
		// owning temp would double-free AND break the chained-inline lowering
		// (the hop through a bare value temp loses the nested stamp).
		!(
			node.target.node_type === "access" &&
			(node.target as AccessNode).access.node_type === "access_func" &&
			(((node.target as AccessNode).access as AccessFunctionCallNode).inline_nested_access ===
				true ||
				((node.target as AccessNode).access as AccessFunctionCallNode).returns_row === true ||
				((node.target as AccessNode).access as AccessFunctionCallNode).view_row_read === true)
		) &&
		// D3: a STRING call result stays inline — the call-site borrow/owned
		// normalization (string_return_analysis) already emits a balanced
		// statement expression for it (strdup + free of the temp), while a
		// hoisted carrier would take the borrow-carrier convention and leak
		// the accessor's fresh copy.
		!(target_type.name === "string" && !target_type.is_view)
	) {
		const decl = new DeclarationNode(
			node.target.start,
			"private",
			"const",
			`_recv_${status.var_name_counter.value++}`,
			target_type,
			node.target,
		);
		// The ELEMENT BORROW (PERF_PLAN item 4, the expression-temp half):
		// when the hoisted call is a container element read whose container
		// exposes the matching slot-borrow primitive (`List.at` → `slot_ptr`,
		// `Map.get_or_panic` → `get_ptr`), hoist the temp as a SLOT ALIAS
		// instead of an owning copy — the field reads below dereference the
		// slot and the per-read deep copy (a fresh container init + slab
		// memcpy per container field) disappears. `is_ref_binding` routes the
		// build through the ref-local lowering (the call RETURNS the slot
		// pointer; no scope-exit destroy). The alias is policed: every
		// mutation it could observe — a `ref self` call rooted at the temp
		// itself or at its container — reverts the decl to the owning temp
		// (revert_hoisted_element_borrows), restoring the copy semantics an
		// owning read had, so the elision is invisible or absent, never
		// behavior-changing. Untracked owners (shouldn't happen for an
		// instance receiver) keep the copy.
		const slot_call = element_slot_load(node.target, status);
		const borrow_owner = slot_call
			? receiver_owner_of((node.target as AccessNode).target, status)
			: undefined;
		if (borrow_owner && slot_call) {
			decl.is_ref_binding = true;
			// The rewrite check_declaration_node's ref branch would perform
			// (hoisted temps are never checked): the read becomes the slot
			// primitive. The call was checked as the read spelling, whose
			// bounds contract is identical, so the rewrite is
			// verification-neutral. revert_element_borrow_decl reverses it.
			slot_call.name = slot_load_primitive(slot_call);
			slot_call.is_element_slot_load = true;
			if (!status.hoisted_element_borrows) status.hoisted_element_borrows = new Map();
			status.hoisted_element_borrows.set(decl.name, { decl, owner: borrow_owner });
		} else if (
			node.target.node_type === "access" &&
			(node.target as AccessNode).access.node_type === "access_func" &&
			call_returns_borrow((node.target as AccessNode).access as AccessFunctionCallNode)
		) {
			// An element read that can't alias its slot (no slot primitive,
			// or an untracked container): the temp is an owning COPY, so a
			// chained mutation through it would be silently lost.
			if (!status.hoisted_element_copies) status.hoisted_element_copies = new Map();
			status.hoisted_element_copies.set(
				decl.name,
				((node.target as AccessNode).access as AccessFunctionCallNode).name,
			);
		}
		status.allocations.push(decl);
		node.target = new ValueNode(node.target.start, decl.name, target_type);
	}

	// A string made just to be split (`read().split(",")`) has to outlive the call:
	// the result's `view` fields point into it.
	if (makes_string(node.target, target_type) && node.access.node_type === "access_func") {
		const { name } = node.access as AccessFunctionCallNode;
		const func = structs_named(status.structs, "string")
			.at(0)
			?.functions.find((f) => f.name === name);
		const result = func?.return_type;
		if (result?.name && !result.is_view && struct_has_view_fields(result.name, status)) {
			const temp = `_param_${status.var_name_counter.value++}`;
			const { start } = node.target;
			status.allocations.push(
				new DeclarationNode(start, "private", "const", temp, target_type, ungroup(node.target)),
			);
			node.target = new ValueNode(start, temp, target_type);
		}
	}

	// So does one that a `??` or an unwrap makes or passes on
	// (`(find(n) ?? Item()).name`, `(load() !! Item()).name`, `load()!.name`).
	if (["op", "match"].includes(ungroup(node.target).node_type)) {
		node.target = hoist_viewed_struct(node.target, target_type, status);
	}

	// Same lifetime gap for an OWNED CLASS result used inline as the receiver
	// (`Thread(fn()).start().result()`): the `mv out T` method handed the
	// caller a fresh instance, and as a bare receiver it never reaches a
	// `#destroy` — for a `Task<T>` handle that destroy IS the future release
	// (result slot, cancel flag, closure, env all leak with it). Hoist the
	// receiver into a scoped `var` declaration so the scope-exit cleanup runs
	// the class destroy, exactly like the stored-handle form. Keyed on the
	// checker's `owned_return` stamp — a borrowed (shared-reference) return
	// aliases an instance someone else owns and must NOT be destroyed here.
	// `var`, not `const`: consuming calls on the handle (`result()`) are
	// `ref self` methods.
	if (
		node.target.node_type === "access" &&
		(node.target as AccessNode).access.node_type === "access_func" &&
		((node.target as AccessNode).access as AccessFunctionCallNode).owned_return &&
		!!status.structs.find(
			(s) =>
				(s.name === target_type.name ||
					(target_type.type_args?.length && s.name === mono_type_name(target_type))) &&
				s.is_class,
		)
	) {
		const decl = new DeclarationNode(
			node.target.start,
			"private",
			"var",
			`_recv_${status.var_name_counter.value++}`,
			target_type,
			node.target,
		);
		status.allocations.push(decl);
		node.target = new ValueNode(node.target.start, decl.name, target_type);
	}

	// `t.commit(x)` on a consuming method (`mv self`) is `T.commit(mv t, x)`:
	// the receiver moves into the call (FunctionNode.consumes_self).
	const consumed = rewrite_consuming_call(node, target_type, status);
	if (consumed !== undefined) return consumed;

	// A `Box<T>` returned by a free function or constructor and used inline
	// as the receiver (`make().f`, `"\{make()}"` — the interpolation's
	// `.to_string()` wrap): the transparent access below reads THROUGH the
	// box, so the box pointer itself is dropped and never destroyed. Hoist
	// it into a scoped temp, which frees it exactly like `const b = make()`
	// (the build's declaration rule: a `func_call` class result is owned
	// unless the callee is scan-detected as borrow-returning).
	if (
		node.target.node_type === "func_call" &&
		!target_type.is_array &&
		!target_type.is_ref &&
		!target_type.is_nullable &&
		is_box_type(target_type.name, status.structs)
	) {
		const decl = new DeclarationNode(
			node.target.start,
			"private",
			"const",
			`_recv_${status.var_name_counter.value++}`,
			target_type,
			node.target,
		);
		status.allocations.push(decl);
		node.target = new ValueNode(node.target.start, decl.name, target_type);
	}

	// Resolve destructuring placeholders (`var [a, b] = expr`) from the RHS
	// type. A positional binding becomes a tuple field (`._i`), an array
	// element (direct index), or a struct/class field (`.name`). See
	// parse_destructuring.
	if (node.access.node_type === "access_field") {
		const af = node.access as AccessFieldNode;
		if (af.is_destructure) {
			const i = af.destructure_index!;
			if (target_type.is_array) {
				if (af.destructure_move) {
					add_error(
						status,
						"mv_destructuring_needs_tuple",
						`mv destructuring requires a tuple or struct (an array element has no field storage to revalidate)`,
						node.start,
					);
					return false;
				}
				if (af.is_destructure_rename) {
					add_error(
						status,
						"cannot_rename_elements",
						`Cannot rename elements when destructuring an array`,
						node.start,
					);
					return false;
				}
				// Arrays may only be destructured when their length is known
				// at compile time (literals, constant ranges, Array.with, ...).
				const len_node = target_type.length;
				const known_len =
					len_node && len_node.node_type === "value"
						? parseInt((len_node as ValueNode).value, 10)
						: NaN;
				if (Number.isNaN(known_len)) {
					add_error(
						status,
						"cannot_destructure_array",
						`Cannot destructure an array whose length is not known at compile time`,
						node.start,
					);
					return false;
				}
				if (i >= known_len) {
					add_error(
						status,
						"cannot_destructure_index_array",
						`Cannot destructure index ${i} of an array with length ${known_len}`,
						node.start,
					);
					return false;
				}
				// Rewrite to `.at(i)` and dispatch as a method call. The index
				// is a compile-time constant within bounds (validated above), so
				// skip the `.at` parameter constraint (bounds) check.
				const idx = new ValueNode(node.start, String(i), new Type("int"));
				const fc = new AccessFunctionCallNode(node.start, "at", new Type(""), [idx]);
				fc.skip_bounds_check = true;
				node.access = fc;
				return check_access_function_node(target_type, node.target, fc, status);
			}
			// Struct/class or tuple: if the target has a field matching the
			// binding name, treat it as named field access; otherwise rewrite
			// to the tuple's positional `._i` field.
			const struct = structs_named(status.structs, target_type.name).at(0);
			const has_named_field = !!struct?.fields.find((f) => f.name === af.name);
			if (has_named_field) {
				af.is_destructure = undefined;
				// fall through to normal field access below
			} else if (struct) {
				if (af.is_destructure_rename) {
					add_error(
						status,
						"field_not_found",
						`Field '${af.name}' not found on ${target_type.name}`,
						node.start,
					);
					return false;
				}
				// Tuple positional destructure: validate the index against the
				// tuple's arity (the auto-generated fields `_0`..`_(N-1)`).
				if (struct.name.startsWith("_Tuple_") && i >= struct.fields.length) {
					add_error(
						status,
						"cannot_destructure_index_tuple",
						`Cannot destructure index ${i} of a tuple with ${struct.fields.length} elements`,
						node.start,
					);
					return false;
				}
				af.name = `_${i}`;
				af.is_destructure = undefined;
				// fall through to normal field access below
			} else {
				add_error(
					status,
					"cannot_destructure_value",
					`Cannot destructure value of type ${target_type.name}`,
					node.start,
				);
				return false;
			}
		}
	}

	// Check that class-type variables are initialized before field/method access
	if (
		node.target.node_type === "value" &&
		target_type.name &&
		is_class_type(target_type.name, status)
	) {
		const var_name = (node.target as import("../nodes/ValueNode.ts").default).value;
		const decl = status.values.findLast((v) => v.name === var_name);
		if (decl && decl.is_set === false && !status.allow_null_value) {
			add_error(
				status,
				"variable_not_initialized",
				`Variable '${var_name}' is not initialized`,
				node.target.start,
			);
			return false;
		}
	}

	// A `view T` is a borrowed SLICE of T elements (SPEC, "Views"), not a
	// borrowed T: a T field read through it (`v.n`) is an element-less read.
	if (
		node.access.node_type === "access_field" &&
		target_type.is_view &&
		!target_type.is_array &&
		target_type.name !== "string" &&
		target_type.name !== "char"
	) {
		const field_name = (node.access as AccessFieldNode).name;
		const elem_struct = structs_named(status.structs, target_type.name).at(-1);
		if (elem_struct?.fields.some((f) => f.name === field_name)) {
			const base = expr_to_string(node.target) || "the view";
			add_error(
				status,
				"view_used_as_element",
				`'${base}' is a view of ${target_type.name} elements, not a ${target_type.name} --> read an element first ('${base}.at(i).${field_name}'), or take a plain '${target_type.name}' parameter`,
				node.target.start,
			);
			return false;
		}
	}

	switch (node.access.node_type) {
		case "access_field":
		case "access_func": {
			// STRUCT_PLAN_3 B2 — transparent access through a Box: `box.f`
			// resolves against the POINTEE's fields; rewrite the chain in
			// place to `box.value.f` (`box.g(...)` to `box.value.g(...)`)
			// and re-dispatch. `value` itself is not reachable (it IS the
			// box). The rewrite covers assignment targets for free: the
			// assignment checks its left_value through this same path.
			if (
				!target_type.is_array &&
				is_box_type(target_type.name, status.structs) &&
				(node.access as AccessFieldNode).name !== "__value"
			) {
				node.target = new AccessNode(
					node.target.start,
					node.target,
					new AccessFieldNode(node.target.start, "__value"),
				);
				return check_access_node_inner(node, status);
			}
			// `make().length`, `(xs + ys).at(0)`: read off a named temp, which
			// gives the backends a home for the array and frees it after use.
			if (target_type.is_array && is_owned_array_call(node.target)) {
				node.target = hoist_array_temp(node.target, target_type, status);
			}
			// A literal read in place (`"\{[1.5, 2.5]}"`, `[1, 2].length`): the
			// backends only materialize a literal at a declaration.
			if (target_type.is_array && ungroup(node.target).node_type === "array") {
				node.target = hoist_array_temp(node.target, target_type, status);
			}
			if (node.access.node_type === "access_field") {
				return check_access_field_node(
					target_type,
					node.target,
					node.access as AccessFieldNode,
					status,
				);
			}
			const call = node.access as AccessFunctionCallNode;
			const at = status.allocations.length;
			if (!check_access_function_node(target_type, node.target, call, status)) return false;
			// The arguments' calls now run before the statement: so must the
			// receiver's (SPEC, "Evaluation Order").
			node.target = keep_receiver_first(node.target, target_type, call, at, status);
			return true;
		}
	}

	return true;
}

/**
 * Resolve a generic-enum access (`Result.ok(5)`, `Option.none`) against the
 * concrete instantiation implied by the expected type — either the bare
 * generic with type args (`Result<int, string>`) or its already-rewritten
 * mono annotation (`Result_int_string`, whose `type_args` are preserved).
 * Returns the mono enum and rewrites the target value node to the mono name
 * so the build phase emits the mono's case constructors; returns null when
 * no concrete instantiation is available.
 */
function resolve_generic_enum_access(
	enum_node: import("../nodes/EnumNode.ts").default,
	target: BaseNode,
	status: CheckStatus,
): import("../nodes/EnumNode.ts").default | undefined {
	const expected = status.expected_type;
	if (expected?.name) {
		// The expected type may already BE a monomorphized instantiation
		// (annotations are rewritten to the mono name during check, with type
		// args cleared) — use it directly and just retarget the value node.
		// find_mono_enum also recovers monos that were created inside a cloned
		// check scope (their status.enums died with the scope; the root
		// statement survives).
		const direct = find_mono_enum(expected.name, status);
		if (direct) {
			if (target.node_type === "value" && (target as ValueNode).value !== direct.name) {
				(target as ValueNode).value = direct.name;
				(target as ValueNode).type = new Type(direct.name);
			}
			return direct;
		}
	}
	let args: Type[] | undefined;
	if (expected?.name === enum_node.name) {
		args = expected.type_args;
	} else if (
		expected?.type_args?.length === enum_node.type_params.length &&
		mono_type_name(enum_node.name, expected.type_args) === expected.name
	) {
		args = expected.type_args;
	}
	if (!args?.length || args.length !== enum_node.type_params.length) return undefined;
	const mono = monomorphize_enum(enum_node, args, status);
	if (mono && target.node_type === "value") {
		(target as ValueNode).value = mono.name;
		(target as ValueNode).type = new Type(mono.name);
	}
	return mono ?? undefined;
}

/**
 * Resolve a generic-typed receiver (`List<Diff>`) to its monomorphized
 * struct, MATERIALIZING the instantiation on demand when no mono exists yet.
 *
 * A receiver's generic annotation is only instantiated eagerly at sites that
 * run after the declaring type is registered (param checks, explicit local
 * declarations, the callee's own body). A cross-file value typed from a
 * callee's return annotation — `const diffs = combined(a, b)` where
 * `combined` declares `out List<Diff>` in a later-merged file — arrives as
 * the bare generic plus type args with no mono in the table, because the
 * root gather's `instantiate_generic_type` runs in a single statement-order
 * pass (the library's `List` is registered after the callee's function).
 * Resolving members against the bare generic yields raw type params
 * (`at` -> `out T`), so element-typed access degrades order-dependently
 * ("Field not found", empty-typed conditions). Instantiating here makes
 * resolution merge-order independent; `monomorphize` is idempotent and
 * defers (returns null) when an arg is still an unresolved type param.
 */
/**
 * A call of a consuming method (`func commit = (mv self, …)`) on an instance
 * — `t.commit(x)` — is rewritten to the static the parser lowered it to,
 * `T.commit(mv t, x)`, and re-checked: the receiver is then an ordinary `mv`
 * argument (moved, invalidated, owns-flagged on a conditional path).
 * `undefined` when the call isn't one.
 */
function rewrite_consuming_call(
	node: AccessNode,
	target_type: Type,
	status: CheckStatus,
): boolean | undefined {
	if (node.access.node_type !== "access_func" || target_type.is_array) return undefined;
	const call = node.access as AccessFunctionCallNode;
	if (consumed_calls.has(call)) return undefined;
	const struct =
		(target_type.type_args?.length ? materialize_mono_struct(target_type, status) : undefined) ??
		structs_named(status.structs, target_type.name).at(0);
	const named = struct?.functions.filter((f) => f.name === call.name) ?? [];
	if (!named.length || !named.every((f) => f.consumes_self)) return undefined;
	const target = node.target;
	// Already the static form (`T.commit(mv t)`, or this rewrite's re-check).
	if (target.node_type === "value") {
		const word = (target as ValueNode).value;
		if (
			word !== "self" &&
			!status.values.some((v) => v.name === word) &&
			resolve_declared_type(word, status, (target as ValueNode).qualifier)
		) {
			return undefined;
		}
		// A borrowed receiver has no ownership to hand over: a bare, `ref` or
		// receiver (`self`) parameter, or a `ref` binding. (Only a `mv`
		// parameter — including a consuming method's own `self` — owns.)
		const value = status.values.findLast((v) => v.name === word);
		if (
			value &&
			((value.is_param && !value.is_moved) || value.is_ref_binding || value.is_slot_borrow)
		) {
			add_error(
				status,
				"cannot_consume_borrowed",
				word === "self"
					? `'${call.name}' consumes its receiver, but 'self' is borrowed here — only a method that takes 'mv self' can consume it`
					: `'${call.name}' consumes its receiver, but '${word}' is borrowed — declare it 'mv' to own it`,
				node.start,
			);
			return false;
		}
		if (status.hoisted_element_borrows?.has(word) || status.hoisted_element_copies?.has(word)) {
			add_error(
				status,
				"cannot_consume_element",
				`'${call.name}' consumes its receiver — a container's element can't be consumed in place; remove it from the container first`,
				node.start,
			);
			return false;
		}
	}
	// The static is called on this receiver's own instantiation (`Cell_string`),
	// not the bare generic, whose statics resolve against any instantiation.
	const type_name = new ValueNode(target.start, struct!.name, new Type(struct!.name));
	// The receiver becomes argument 0 (`mv`): shift the parser's per-argument
	// records past it.
	call.params.unshift(target);
	if (call.param_names) call.param_names.unshift(undefined);
	call.ref_param_indices = call.ref_param_indices?.map((i) => i + 1);
	call.move_param_indices = [0, ...(call.move_param_indices?.map((i) => i + 1) ?? [])];
	if (call.swap_params) {
		call.swap_params = new Map([...call.swap_params].map(([i, e]) => [i + 1, e]));
	}
	node.target = type_name;
	consumed_calls.add(call);
	return check_node(node, status);
}

/** Calls already rewritten by rewrite_consuming_call (re-checked as statics). */
const consumed_calls = new WeakSet<AccessFunctionCallNode>();

function materialize_mono_struct(type: Type, status: CheckStatus): StructNode | undefined {
	if (!type.type_args?.length) return undefined;
	const generic = structs_named(status.structs, type.name).at(-1);
	if (!generic?.is_generic || generic.type_params.length !== type.type_args.length) {
		return undefined;
	}
	const mono_name = mono_type_name(type);
	if (!structs_named(status.structs, mono_name).at(0)) {
		monomorphize(generic, type.type_args, status);
	}
	return structs_named(status.structs, mono_name).at(0);
}

/**
 * After the whole program is checked: a static called on a bare generic
 * (`Task.check_cancelled()`) runs as any mono's copy of the method, so
 * instantiate one (every type param `int`) only when the program has none.
 * Deciding at the end keeps it independent of check order — a
 * `Coroutine.set_cooperative()` above the first `Coroutine(...)` finds that
 * spawn's mono.
 */
export function materialize_static_monos(status: CheckStatus): void {
	for (const name of static_mono_requests) ensure_static_mono(name, status);
}

// Per check() run (begin_static_mono_requests): the checker clones its
// status for nested bodies, so the requests live here instead.
let static_mono_requests = new Set<string>();

/** Start a fresh request set; returns a function that restores the previous one. */
export function begin_static_mono_requests(): () => void {
	const saved = static_mono_requests;
	static_mono_requests = new Set();
	return () => {
		static_mono_requests = saved;
	};
}

function ensure_static_mono(name: string, status: CheckStatus): void {
	const generic = structs_named(status.structs, name).at(-1);
	if (!generic?.is_generic) return;
	static_owner_mono(generic, status);
}

/**
 * A concrete instantiation of `generic` to run one of its statics: an
 * existing mono, or an `int` one. The backends resolve a static called on
 * a bare generic to any `Name_…` mono (build_access_node), so the same test
 * decides whether one is needed.
 */
function static_owner_mono(generic: StructNode, status: CheckStatus): StructNode | undefined {
	// One of THIS template's monos: a mono records only the source name, so
	// two same-named local templates (`main_Holder`, `f_Holder`) also need
	// the template's own (labelled) name as the mono's prefix.
	const source = generic.source_name ?? generic.name;
	const existing = status.structs.find(
		(s) => !s.is_generic && s.generic_name === source && s.name.startsWith(`${generic.name}_`),
	);
	if (existing) return existing;
	return (
		monomorphize(
			generic,
			generic.type_params.map(() => new Type("int")),
			status,
		) ?? undefined
	);
}

function check_access_field_node(
	target_type: Type,
	target: BaseNode,
	node: AccessFieldNode,
	status: CheckStatus,
): boolean {
	let struct = structs_named(status.structs, target_type.name).at(0);
	if (struct?.is_generic && target_type.type_args?.length) {
		struct = materialize_mono_struct(target_type, status) || struct;
	}
	let field = struct?.fields.find((f) => f.name === node.name);
	if (!field) {
		// Are we accessing a field in a trait?
		const trait = status.traits.find((s) => s.name === target_type.name);
		if (trait) {
			field = trait?.fields.find((f) => f.name === node.name);
		}
	}
	if (!field) {
		// Are we accessing a field in a struct with a trait and a default value?
		const struct = structs_named(status.structs, target_type.name).at(0);
		if (struct) {
			for (let trait_name of struct.traits) {
				const trait = status.traits.find((s) => s.name === trait_name);
				if (trait) {
					field = trait.fields.find((f) => f.name === node.name && f.value);
					if (field) break;
				}
			}
		}
	}
	// HACK:
	// (An array of enums is named by its element: `xs.length` on an
	// `Array<Tag>` is the array's, not a case of `Tag`.)
	if (!field && !target_type.is_array) {
		// Are we accessing an enum case?
		let enum_node = status.enums.find((e) => e.name === target_type.name);
		if (enum_node?.is_generic) {
			enum_node = resolve_generic_enum_access(enum_node, target, status);
			if (!enum_node) {
				add_error(
					status,
					"generic_enum_needs_type_arguments",
					`Generic enum ${target_type.name} requires concrete type arguments to access .${node.name}`,
					node.start,
				);
				return false;
			}
		}
		if (enum_node) {
			const enum_case = enum_node.cases.find((c) => c.name === node.name);
			if (enum_case) relabel_enum_receiver(target, enum_node);
			if (enum_case) {
				// Variable-mode (case) construction: an expected case-mono type
				// (`var Res.ok r = Res.ok`) stamps the mono and rewrites the
				// target so both backends construct the variant-sized value.
				// Only a bare `Res` receiver rewrites (the stamp requires the
				// target text swap).
				const mono =
					target.node_type === "value"
						? case_mono_for_construction(
								enum_node,
								enum_case.name,
								status.expected_type?.name,
								status,
							)
						: undefined;
				node.type = new Type(mono ? mono.name : enum_node.name);
				if (mono) {
					const tv = target as ValueNode;
					tv.value = mono.name;
					tv.type = new Type(mono.name);
				}
				return true;
			} else {
				if (enum_node.has_associated_data) {
					for (const c of enum_node.cases) {
						const param = c.params.find((p) => p.name === node.name);
						if (param) {
							node.type = param.type;
							return true;
						}
					}
				}
				add_error(
					status,
					"unknown_enum_case",
					`Unknown enum case: ${target_type.name}.${node.name}`,
					node.start,
				);
				return false;
			}
		}
	}
	if (!field) {
		// Are we accessing a bitset case?
		const bitset_node = status.bitsets.find((b) => b.name === target_type.name);
		if (bitset_node) {
			if (bitset_node.cases.includes(node.name)) {
				node.type = new Type(target_type.name);
				return true;
			} else {
				add_error(
					status,
					"unknown_bitset_case",
					`Unknown bitset case: ${target_type.name}.${node.name}`,
					node.start,
				);
				return false;
			}
		}
	}
	if (!field) {
		// Are we accessing length in an array
		if (target_type.is_array && node.name === "length") {
			node.type = new Type("int");
			return true;
		}
		// Are we accessing length on a string (computed property → strlen)
		if (target_type.name === "string" && node.name === "length") {
			node.type = new Type("int");
			return true;
		}
		// view T.length — the slice's stored element count (no strlen, no field)
		if (target_type.is_view && node.name === "length") {
			node.type = new Type("int");
			return true;
		}
	}
	if (!field) {
		const struct = structs_named(status.structs, target_type.name).at(0);
		const func = struct?.functions.find((f) => f.name === node.name);
		if (func) {
			const func_type = new Type("func");
			func_type.func_params = func.params;
			func_type.func_return_type = func.return_type;
			node.type = func_type;
			return true;
		}
	}
	if (!field) {
		const enum_node = status.enums.find((e) => e.name === target_type.name);
		if (enum_node && enum_node.has_associated_data) {
			for (const c of enum_node.cases) {
				const param = c.params.find((p) => p.name === node.name);
				if (param) {
					node.type = param.type;
					return true;
				}
			}
		}
	}
	if (field && names_a_type(target, status)) {
		// A field, `const` or not, lives in an instance: a type has none to read.
		add_error(
			status,
			"instance_field_on_type",
			`'${node.name}' is a field of each '${(target as ValueNode).value}' value — read it from one ('value.${node.name}'), or declare a function without 'self' to call on the type`,
			node.start,
		);
		return false;
	}
	if (field) {
		// Scope gate (docs/SCOPING.md): the accessing file must reach the
		// field's namespace — its own, an ancestor, or an import;
		// `internal` fields (Buffer's slab pointer, StringBuilder's capacity
		// plumbing) only from inside the declaring package; unmarked fields
		// only from the namespace and its descendants. A field's declaring
		// namespace is its struct's (`field.scope`); a monomorphized field
		// clone resolves through its mono struct (whose namespace rides the
		// template's). Trusted (`allow_internal`) builds keep pre-scoping
		// access.
		const field_struct = structs_named(status.structs, target_type.name).at(-1);
		const field_ns = decl_namespace(field.scope) ?? decl_namespace(field_struct);
		const field_vis = (field.visibility ?? "pub") as "pub" | "private" | "internal";
		// Built-in scalar fields are language surface — never gated.
		const field_builtin =
			decl_is_builtin_scoped(field) ||
			(!!field_struct && built_in_types.includes((field_struct as { name?: string }).name ?? ""));
		const field_ctx =
			!status.allow_internal &&
			!status.is_mono_body_recheck &&
			field_ns !== undefined &&
			!field_builtin
				? accessor_context(status)
				: undefined;
		if (field_ctx && field_ns !== undefined) {
			const { ns: accessor_ns, imports, roots } = field_ctx;
			if (!is_visible(field_ns, field_vis, accessor_ns, imports, roots)) {
				if (field_vis === "pub") {
					// Name the owning type, never the field: a through-Box
					// access resolves the compiler's `__value` slot.
					const owner =
						(field.scope as { name?: string } | undefined)?.name ??
						field_struct?.name ??
						target_type.name;
					report_not_imported(
						status,
						field_ctx,
						field_ns,
						user_type_name(owner, status),
						node.start,
					);
				} else {
					add_error(
						status,
						"cannot_access_field",
						`Can't access ${field_vis} field: ${node.name}`,
						node.start,
					);
					return false;
				}
			}
		}
		node.type = field.type;
		// Materialization can be deferred for a receiver whose type args
		// are themselves generic (`Box<Buffer<T>>` inside a generic body —
		// the nested arg defers the mono), leaving `field.type` as the
		// DECLARED bare param (`Box.__value: T`). Substitute the
		// receiver's type argument so the through-box access resolves
		// against the argument's type, exactly as the mono'd struct's
		// field would have.
		if (struct?.is_generic && target_type.type_args?.length === struct.type_params.length) {
			const param_index = struct.type_params.indexOf(node.type.name);
			if (param_index >= 0) {
				node.type = target_type.type_args[param_index];
			}
		}
		// Reading through a const-ref base keeps the const: `w.__value`
		// on a `Box<T>` binding extracted from a const source is itself a
		// const reference (the box-transparent rewrite routes through
		// this field read), so the mutating-dispatch and field-write
		// const checks see it downstream.
		if (!node.type.is_const_ref && target.node_type === "value") {
			const base = status.values.findLast((v) => v.name === (target as ValueNode).value);
			if (base?.type?.is_const_ref) {
				// The type may be the field declaration's own: flag a copy, or
				// every other read of the field turns const too.
				node.type = clone_whole_type(node.type);
				node.type.is_const_ref = true;
			}
		}
		// A `view T` field read whose struct's source was mutated since the
		// field was stored (`doc = …` after `line.text = doc.slice(…)`) is
		// a dangling borrow — reject the read. Writing over the field (the
		// assignment target path) is exempt: that re-points it. The field
		// name narrows to the precise poison tier: a sibling field sourced
		// from an untouched variable stays readable.
		const holder =
			field.type.is_view && !status.is_assignment_target ? root_and_path_of(target) : undefined;
		if (holder) {
			const { root } = holder;
			const path = [...holder.path, node.name].join(".");
			note_view_field_read(root, path, node.start, status);
			if (view_fields_invalidated(root, status, path)) {
				add_error(
					status,
					"view_field_invalidated",
					`view field '${node.name}' was invalidated by a mutation of its source; re-fetch it after the mutation`,
					node.start,
				);
				return false;
			}
		}
	} else {
		add_error(status, "field_not_found", `Field not found: ${node.name}`, node.start);
		return false;
	}

	return true;
}

/**
 * Whether `target` is a type itself: a bare word that names a declared type,
 * with no value of that name in scope (`Task`, not `task`). Hoisted receiver
 * temps and chained receivers are instances.
 */
function names_a_type(target: BaseNode, status: CheckStatus): boolean {
	if (target.node_type !== "value") return false;
	const { value, qualifier } = target as ValueNode;
	return (
		!!value &&
		value !== "self" &&
		!status.values.some((v) => v.name === value) &&
		!!resolve_declared_type(value, status, qualifier)
	);
}

export function check_access_function_node(
	target_type: Type,
	target: BaseNode,
	node: AccessFunctionCallNode,
	status: CheckStatus,
): boolean {
	// A function value (`sb.length` without parentheses, or a func local)
	// has no `to_string` — interpolating one used to fail only at link time.
	if (node.name === "to_string" && target_type.name === "func" && !target_type.is_array) {
		add_error(
			status,
			"function_value_no_string",
			"A function value has no string form — call it with '()' to use its result",
			target.start,
		);
		return false;
	}
	// `self.<field>.on_<event>(closure)` — the handler desugar
	// (docs/HANDLERS.md): checker-interpreted on control receivers (the
	// name-keyed precedent is Nursery.start below). The closure body is
	// hoisted into a hidden method on the enclosing struct, the site checks
	// into a dispatch arm on the synthesized `handle_clicks`, and the
	// registration itself emits no code. `undefined` means "not a handler
	// registration" — resolve the member ordinarily.
	const handler = try_check_handler_registration(target_type, target, node, status);
	if (handler !== undefined) {
		return handler;
	}

	// Escape hatch: `name.start(Thread(fn(args)))` spawns the wrapped call
	// into the nursery referenced by the receiver. The single parameter is
	// the compiler-special Thread constructor wrapping the call to spawn.
	// See ASYNC.md, "Escape hatch: passing the nursery", and ASYNC.md.
	// Special-cased (rather than a real method on Nursery) because the spawn
	// needs the per-site trampoline machinery. (Thread.start / Coroutine.start
	// are ordinary library methods — docs/ASYNC.md; only this escape hatch
	// remains special-cased.)
	if (target_type.name === "Nursery" && node.name === "start") {
		return check_nursery_spawn(node, status);
	}

	// `Coroutine(...).start_on(buf)` was removed: it validated a caller stack
	// buffer, then ran the coroutine on a heap stack anyway. Name the
	// replacement rather than a bare "not found".
	if (target_type.name === "Coroutine" && node.name === "start_on") {
		add_error(
			status,
			"start_on_removed",
			"'start_on' was removed — a coroutine always runs on its own stack; use '.start()'",
			node.start,
		);
		return false;
	}

	// A started task is `AsyncScoped`: it belongs to the `async` block it
	// starts in, which joins it (or cancels it on an early exit). Outside
	// one there is no block to own it, so `.start()` needs an enclosing
	// `async` (or a passed `Nursery`: `pool.start(...)`, above). `main` is
	// not implicitly async. Library code (the combinators that start a task
	// in their caller's block, `detach`) is trusted.
	if (
		node.name === "start" &&
		(status.nursery_depth ?? 0) === 0 &&
		!status.current_function?.is_library &&
		structs_named(status.structs, target_type.name).at(0)?.traits.includes("Spawnable")
	) {
		add_error(
			status,
			"start_needs_async_block",
			"'.start()' needs an enclosing 'async' block, which waits for the task — wrap it in 'async { ... }', take a 'ref Nursery pool' and call 'pool.start(...)', or use '.detach()' for a task nothing waits for",
			node.start,
		);
	}

	// Thread.start / Thread.detach / Coroutine.start resolve as ordinary methods
	// on the library spawnables below. The detach capture rule ran at the top
	// (before the receiver hoists hide the ctor node).

	// `view T` builtins: .at is a compiler intrinsic that operates on the
	// (ptr, len) slice directly. It must NOT resolve to the underlying struct's
	// methods (whose #arch bodies expect a pointer self, not a view). The
	// element type is `char` for `view string`, else the view's own name.
	// `.to_string` is string-only (it materializes a char slice into a string).
	// Views are read-only — there is no `.set`.
	if (target_type.is_view) {
		const elem_name =
			target_type.name === "string" && !target_type.view_of_elements ? "char" : target_type.name;
		if (node.name === "at" && node.params.length === 1) {
			for (const param of node.params) {
				check_node(param, status);
			}
			// A view of a nested array's rows (`g.slice(0, 2)`) reads a row:
			// a borrowed heap row buffer.
			node.type = target_type.elem ? clone_type(target_type.elem) : new Type(elem_name);
			if (target_type.elem) node.view_row_read = true;
			// The intrinsic stands in for `Array.at`: a `ref out` element read.
			node.borrow_return = true;
			return true;
		}
		if (node.name === "to_string" && target_type.name === "string") {
			node.type = new Type("string");
			return true;
		}
	}

	// For array types, route method calls to the Array struct
	let effective_type = target_type;
	if (target_type.is_array) {
		// A NESTED array (`int[][]`) at's/set's inline like a raw array —
		// the element is the inner heap array (a reference), and routing
		// through the `Array_int` mono would bake plain-int element types
		// into the substituted body. The build lowers these inline. A
		// chained receiver — `g.at(0).at(1)` / `g.at(0).set(1, 9)` — is the
		// same shape: its value is an inner-array pointer, so it takes the
		// inline form too (the mono call's receiver marshalling would
		// address the pointer slot).
		const chained_nested_receiver =
			target.node_type === "access" &&
			(target as AccessNode).access?.node_type === "access_func" &&
			(target as AccessNode).access &&
			(((target as AccessNode).access as AccessFunctionCallNode).inline_nested_access === true ||
				((target as AccessNode).access as AccessFunctionCallNode).view_row_read === true);
		if (target_type.elem || chained_nested_receiver) {
			if (node.name === "at" && node.params.length === 1) {
				for (const param of node.params) {
					check_node(param, status);
				}
				node.type = target_type.elem ? clone_type(target_type.elem) : new Type(target_type.name);
				node.inline_nested_access = true;
				// The inline form of `Array.at`: a `ref out` element read.
				node.borrow_return = true;
				return true;
			}
			if (node.name === "set" && node.params.length === 2) {
				const elem = target_type.elem ?? new Type(target_type.name);
				if (target_type.elem) {
					// Replacing a ROW: the backends deep-copy the value into the
					// slot and free the displaced row, so the value must be a
					// heap row buffer (see hoist_row_value).
					check_node(node.params[0], status);
					const value = hoist_row_value(node.params[1], target_type.elem, status);
					if (!value) return false;
					node.params[1] = value;
				} else {
					for (const param of node.params) {
						status.expected_type = elem;
						check_node(param, status);
					}
					status.expected_type = undefined;
				}
				node.type = new Type("void");
				node.inline_nested_access = true;
				return true;
			}
		}
		const array_struct = structs_named(status.structs, "Array").at(0);
		if (array_struct) {
			// Monomorphize for the element type if generic. The element keeps
			// its own type args — `Box<Cell>[]` monomorphizes Array for
			// `Box_Cell`, not bare `Box`.
			if (array_struct.type_params.length > 0) {
				let elem_type = new Type(target_type.name);
				elem_type.type_args = target_type.type_args;
				if (target_type.elem && returns_row_element(node.name, status)) {
					elem_type = row_generic_type(target_type.elem);
				}
				const mono = monomorphize(array_struct, [elem_type], status);
				if (mono) {
					effective_type = new Type(mono.name);
				}
			}
		}
	} else if (target_type.name === "Array" && target.node_type === "value") {
		// Static method call on Array (e.g. Array<int>.with(0, 3) or Array.with(0, 3))
		const array_struct = structs_named(status.structs, "Array").at(0);
		if (array_struct && array_struct.type_params.length > 0) {
			const type_args = (target as ValueNode).type_args;
			// `Array<Array<int>>.with(row, n)`: the element is a ROW.
			if (node.name === "with" && type_args?.length === 1 && type_args[0].is_array) {
				return check_nested_with(node, type_args[0], status);
			}
			if (type_args?.length) {
				// Explicit type args: Array<int>.with(0, 3)
				const mono = monomorphize(array_struct, type_args, status);
				if (mono) {
					effective_type = new Type(mono.name);
				}
			} else if (node.params.length > 0 && node.name === "with") {
				// No type args but calling with(): infer T from first arg.
				// The argument has NOT been checked yet, so a constructor call
				// (`Array.with(Point(), n)`) has no stamped type — resolve the
				// declared struct by name, the constructor's result type.
				const first = node.params[0];
				let arg_type = type_from_value_node(first, status);
				if (!arg_type.name && first.node_type === "func_call") {
					const declared = resolve_declared_struct((first as FunctionCallNode).name, status);
					if (declared) arg_type = new Type(declared.name);
					// A generic constructor (`Box<P>(…)`) carries its arguments.
					const call_args = (first as FunctionCallNode).type_args;
					if (declared && call_args?.length) {
						for (const arg of call_args) resolve_type_arg_names(arg, status);
						arg_type.type_args = call_args;
					}
				}
				// An enum case (`Tag.none`, `Tag.name(s)`) is the enum's value.
				if (
					!arg_type.name &&
					first.node_type === "access" &&
					(first as AccessNode).target.node_type === "value"
				) {
					const enum_name = ((first as AccessNode).target as ValueNode).value;
					// By scope: a body-declared enum may be relabelled (`f_Tag`).
					const en = resolve_declared_enum(enum_name, status) as
						| import("../nodes/EnumNode.ts").default
						| undefined;
					if (en && !en.is_generic) arg_type = new Type(en.name);
				}
				// An unchecked call argument (`Array.with(a.to_string(), 2)`) has
				// no stamped type yet: take the element from the declared type
				// (`var Array<string> filled = …`). Left unresolved, the call
				// bound to whichever Array mono happened to be listed first.
				const expected = status.expected_type;
				// `null` names no element type.
				if (arg_type.name === "null") arg_type = new Type("");
				// A nullable-element array (`var Array<int?> a = Array.with(5, 2)`)
				// takes its wrapper slot from the declared type: the value alone
				// would pick the plain `int` array.
				if (expected && nullable_slot_element(expected)) {
					arg_type = new Type(expected.name);
				} else if (
					!arg_type.name &&
					expected?.name &&
					!expected.elem &&
					(expected.is_array || expected.storage_kind === "heap_array")
				) {
					arg_type = new Type(expected.name);
					arg_type.type_args = expected.type_args;
				}
				// No declared type either: a built-in operator expression
				// (`Array.with("ab" + c, 2)`, `Array.with(n * 2, 3)`) takes its
				// operator's result type, read without checking it.
				if (!arg_type.name) {
					const op_type = builtin_op_result_type(first, status);
					if (op_type) arg_type = op_type;
				}
				// Nor a call (`const f = Array.with(a.to_string(), 2)`): type a
				// probe copy of the argument. Its errors and hoisted temps are
				// discarded — the real argument is checked with the call. Only a
				// call is probed (checking an operator expression leaves state
				// behind: a folded literal `+` hoists a temp, and the declaration
				// loses its move facts), and never one holding a `mv` (the probe
				// would record the move).
				const first_is_call =
					first.node_type === "func_call" ||
					(first.node_type === "access" &&
						(first as AccessNode).access.node_type === "access_func");
				if (!arg_type.name && first_is_call && !contains_move(first)) {
					const errors_before = status.errors.length;
					const allocations_before = status.allocations.length;
					const probe = clone_node(first);
					if (check_node(probe, status)) {
						const probed = type_from_value_node(probe, status);
						if (probed?.name && !probed.is_array && !probed.is_view) {
							arg_type = new Type(probed.name);
							arg_type.type_args = probed.type_args;
						}
					}
					status.errors.length = errors_before;
					status.allocations.length = allocations_before;
				}
				if (arg_type.name && !arg_type.is_array) {
					const mono = monomorphize(array_struct, [arg_type], status);
					if (mono) {
						effective_type = new Type(mono.name);
					}
				}
			}
		}
	}

	// Resolve generic type to monomorphized name so we find the right methods
	if (effective_type.type_args?.length && !effective_type.is_array) {
		const mono = materialize_mono_struct(effective_type, status);
		if (mono) {
			effective_type = new Type(mono.name);
		}
	}

	const struct = structs_named(status.structs, effective_type.name).at(0);

	let func: FunctionNode | undefined;
	if (struct) {
		const arg_types = overload_arg_types(node.params, status);
		// `counts.add(word, 1)` with a `view` for its key: the map copies the
		// key itself, and only if it's a new one.
		const [key] = arg_types;
		if (
			node.name === "add" &&
			struct.is_library &&
			struct.generic_name === "Map" &&
			key?.name === "string" &&
			key.is_view &&
			!key.is_array
		) {
			node.name = "add_lent";
			node.synthesized_access = true;
		}
		func = find_function_by_params(struct.functions, node.name, arg_types, node.param_names);
	}

	if (!func) {
		// A tuple written in a body is made after the pass that gives structs
		// their `copy`.
		if (
			node.name === "copy" &&
			struct?.name.startsWith("_Tuple_") &&
			!struct.functions.some((f) => f.name === "copy")
		) {
			synthesize_copy_method(struct, status);
			const copy = struct.functions.find((f) => f.name === "copy");
			if (copy && !copy.checked) check_late_method(copy, struct, status);
		}
		// No exact overload (a generic one's parameters don't compare by
		// type yet): prefer one taking this many arguments.
		const named = struct?.functions.filter((f) => f.name === node.name) ?? [];
		const argc = node.params.length;
		func =
			(named.length > 1
				? named.findLast((f) => {
						const params = f.params.filter((p) => !p.is_self_param);
						return (
							params.length === argc ||
							(params.some((p) => p.is_variadic) && params.length - 1 <= argc)
						);
					})
				: undefined) ?? named.at(-1);
	}
	if (!func && (node.name === "destroy" || node.name === "init")) {
		func = struct?.functions.findLast((f) => f.name === `#${node.name}`);
	}

	if (!func) {
		// Are we accessing a func in a trait?
		const trait = status.traits.find((s) => s.name === target_type.name);
		if (trait) {
			func = trait.functions.find((f) => f.name === node.name);
			// A generic trait's method seen through a receiver that spells its
			// arguments (`ref Maker<int> m; m.peek()`): resolve against the
			// signature with the trait's parameters bound, or the call keeps
			// the trait's own `T` (an unknown type in both backends).
			if (func) func = bind_generic_trait_method(func, trait, target_type, status);
			// Devirtualization (PERF_PLAN item 11): when the trait-typed
			// receiver is a bare local whose binding provably holds one known
			// conformer, stamp the concrete class so both backends lower a
			// direct `<Class>_<method>` call instead of the vtable dispatch.
			if (func) {
				reject_unchecked_trait_call(func, trait, node.start, status);
				stamp_devirtualized_trait_call(node, target, target_type.name, trait, status);
			}
		}
	}

	if (!func) {
		// Are we accessing a func in a struct with a trait and a default value?
		const struct = structs_named(status.structs, target_type.name).at(0);
		if (struct) {
			for (let trait_name of struct.traits) {
				const trait = status.traits.find((s) => s.name === trait_name);
				if (trait) {
					func = trait.functions.find((f) => f.name === node.name && f.has_body);
					if (func) break;
				}
			}
		}
	}

	if (!func) {
		// Method dispatch on a type-parameter-typed receiver inside a generic
		// body (e.g. `key.hash()` where `key: TK` and `TK: Hashable`). The
		// concrete type isn't known until monomorphization, so resolve against
		// any trait that declares the method — the trait bound is enforced when
		// the generic is instantiated, and the monomorphized body is re-checked
		// against the concrete type. This gives the generic-body check the
		// method's signature (return type) for structural type-checking.
		const receiver_is_unresolved =
			!structs_named(status.structs, target_type.name).at(0) &&
			!status.traits.find((t) => t.name === target_type.name) &&
			!status.enums.find((e) => e.name === target_type.name) &&
			!status.bitsets.find((b) => b.name === target_type.name);
		if (receiver_is_unresolved) {
			for (const trait of status.traits) {
				const trait_func = trait.functions.find((f) => f.name === node.name);
				if (trait_func) {
					func = trait_func;
					break;
				}
			}
		}
	}

	if (!func) {
		// Are we calling an enum case constructor?
		let enum_node = status.enums.find((e) => e.name === target_type.name);
		if (enum_node?.is_generic) {
			// `Result.ok(5)` on a generic enum resolves through the concrete
			// instantiation implied by the expected type; the target value is
			// rewritten to the mono name so the build emits the mono's
			// constructor (`Result_int_string_ok_init`).
			enum_node = resolve_generic_enum_access(enum_node, target, status);
			if (!enum_node) {
				add_error(
					status,
					"generic_enum_needs_type_arguments",
					`Generic enum ${target_type.name} requires concrete type arguments to construct .${node.name}`,
					node.start,
				);
				return false;
			}
		}
		if (enum_node) {
			const enum_case = enum_node.cases.find((c) => c.name === node.name);
			if (enum_case) relabel_enum_receiver(target, enum_node);
			if (enum_case) {
				// Variable-mode (case) construction: an expected case-mono type
				// (`var Res.ok r = Res.ok(5)`) stamps the mono type and rewrites
				// the target so both backends construct the variant-sized value
				// (the mono's `_init`/temp, tag from the ORIGINAL case index).
				// Only a bare `Res` receiver rewrites — the stamp requires the
				// target text swap, so anything else keeps the base lowering.
				const mono =
					target.node_type === "value"
						? case_mono_for_construction(
								enum_node,
								enum_case.name,
								status.expected_type?.name,
								status,
							)
						: undefined;
				node.type = new Type(mono ? mono.name : enum_node.name);
				if (mono) {
					const tv = target as ValueNode;
					tv.value = mono.name;
					tv.type = new Type(mono.name);
				}
				node.is_static = true;

				wrap_args_for_params(enum_case.params, node);
				for (let param of node.params) {
					check_node(param, status);
				}
				// A CLASS/TRAIT case payload is an OWNING slot — enforce the
				// ownership contract (see enforce_case_payload_ownership).
				enforce_case_payload_ownership(enum_case.name, enum_case.params, node.params, node, status);
				// The in-place construction stamp (enum-payload tranche): direct
				// call arguments of the payload type construct straight into the
				// payload slot. Runs BEFORE the string hoist, whose skip list is
				// this stamp — a stamped string argument's fresh buffer is claimed
				// by the payload, and hoisting it would double-free.
				stamp_in_place_enum_payloads(enum_case, node.params, node, status);
				// A computed string argument (`s.copy()`, a call) needs an owning
				// temp — the case ctor strdups the payload, so the argument's own
				// storage must survive to a scope exit (see hoist_case_string_arg_temp).
				hoist_case_string_arg_temp(
					enum_case.params,
					node.params,
					status,
					node.in_place_payload_indices,
				);

				return true;
			}
		}
	}

	// Make sure the function exists
	if (!func) {
		// For enum/bitset types, delegate to_string to int
		if (
			node.name === "to_string" &&
			(status.enums.find((e) => e.name === target_type.name) ||
				status.bitsets.find((b) => b.name === target_type.name))
		) {
			const int_struct = structs_named(status.structs, "int").at(0);
			func = int_struct?.functions.find((f) => f.name === "to_string");
		}
	}
	if (!func) {
		// `s.f(args)` where `f` is a func-typed FIELD (not a method): an
		// indirect call through the stored code pointer. The field carries the
		// signature on func_params/func_return_type; mark the node so the
		// backends lower it as an indirect call (C casts the field to the
		// signature, aarch64 loads it and `blr`s). Args are checked like any
		// call's.
		const func_field = struct?.fields.find((fd) => fd.name === node.name && fd.func_params);
		if (func_field) {
			node.is_func_field_call = true;
			const signature = new FunctionNode(
				0,
				"pub",
				node.name,
				func_field.func_return_type || new Type("void"),
				func_field.func_params,
			);
			if (!check_function_call(node, status, signature)) return false;
			node.type = func_field.func_return_type || new Type("void");
			return true;
		}
	}

	if (!func) {
		// Inside a derived trait-default body the position points at the
		// library body, not the conformer — say what happened instead.
		const in_derived =
			node.spawn_of !== undefined || status.current_function?.is_trait_default_binding;
		// A camelCase call of a snake_case method: `f.readAll()` for `read_all`.
		const snake_name = node.name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
		const has_snake_name =
			snake_name !== node.name && struct?.functions.some((f) => f.name === snake_name);
		add_error(
			status,
			"function_not_found",
			`Function not found: ${target_type.name}.${node.name}${
				in_derived
					? " (inside compile-time-generated code — the derived body's field type lacks this method; write it on the field's type, or skip the field)"
					: has_snake_name
						? ` --> use '${snake_name}'`
						: ""
			}`,
			node.start,
		);
		return false;
	}

	// Static/instance discipline: a method that declares `self` dispatches on
	// an INSTANCE receiver; a method with no `self` parameter is static and is
	// called on the TYPE. Whether a member is static must not depend on the
	// call's context, so the receiver form has to match the declaration —
	// `Type.static(...)` / `instance.method(...)` are the only valid shapes.
	const receiver_is_type_name = names_a_type(target, status);
	if (func.params[0]?.is_self_param && receiver_is_type_name) {
		add_error(
			status,
			"instance_method_on_type",
			`'${target_type.name}.${node.name}' is an instance method — call it on an instance ('value.${node.name}(…)')`,
			node.start,
		);
		return false;
	}
	if (!func.params[0]?.is_self_param && !receiver_is_type_name) {
		add_error(
			status,
			"static_method_on_instance",
			`'${node.name}' is a static method of '${target_type.name}' — call it on the type ('${target_type.name}.${node.name}(…)')`,
			node.start,
		);
		return false;
	}
	// A static called on a bare generic (`Task.check_cancelled()`) runs as
	// some mono's copy of the method — the backends pick any instantiated
	// one. Record it; materialize_static_monos supplies one at the end of
	// checking if the program has none.
	// Not from inside a generic body (Task's own methods): that body only
	// runs as a mono's copy, which names its own mono.
	const in_generic_body = status.stack.some((n) => {
		if (n.node_type !== "func") return false;
		const owner = (n as FunctionNode).scope as StructNode | undefined;
		return (
			!!(n as FunctionNode).is_generic || (owner?.node_type === "struct" && !!owner.is_generic)
		);
	});
	if (receiver_is_type_name && !target_type.type_args?.length && !in_generic_body) {
		static_mono_requests.add(target_type.name);
	}

	// `List<T>.copy()` (and `StableList`'s, `Set`'s) deep-copies by copying each element by value (mv
	// element types get independent heap copies via Buffer's deep-copy-on-
	// store). For a class/trait element type the copy would silently share
	// every stored instance between the source and the copy — each list's
	// #destroy frees the stored instances, a runtime double-free. That is
	// exactly the shared-ownership pattern `dst.push(src.at(i))` rejects;
	// Nomen has no auto-clone (single ownership), so reject the call too.
	// An OWNING-STRUCT element is the same hazard post-R: the byte-copy
	// shares the instance's heap resources (its Box/List/string fields).
	// A `Box<T>` element is the exception: the body clones each wrapper.
	// `to_array()` copies the same way, with the same hazard. The signature
	// says which calls copy — a library method whose plain `out` result is a
	// fresh list of the receiver's own type or a fresh array — not the
	// method's name.
	const ret = func.return_type;
	const ret_is_array = !!ret?.is_array || ret?.storage_kind === "heap_array";
	// `Map.keys()` / `values()` and `Set.to_list()` copy one type argument's
	// elements into a fresh list.
	const listed_arg =
		func.is_library && struct?.traits.includes("SlotWalkable")
			? listed_type_param(struct, func.name, status)
			: undefined;
	const copies_elements =
		!!func.is_library &&
		!!ret &&
		!ret.is_ref &&
		!ret.is_view &&
		(ret_is_array ||
			listed_arg !== undefined ||
			(!!struct && (ret.type_args?.length ? mono_type_name(ret) : ret.name) === struct.name));
	if (copies_elements) {
		// Any one-element container (`List`, `StableList`, `Set`): the element
		// is its single type argument, read off the written receiver type or
		// the mono struct it resolved to. Array has its own check
		// (check_function_call), keyed on the array receiver.
		const container =
			target_type.type_args?.length === 1 && !target_type.is_array
				? target_type.name
				: struct?.source_type_args?.length === 1
					? (struct.generic_name ?? "")
					: "";
		const one_elem = !!container && container !== "Array";
		// A container of several type arguments (`Map<K, V>`) copies each
		// stored value: any argument that can't be copied blocks the copy.
		const all_args = target_type.is_array
			? undefined
			: (target_type.type_args ?? struct?.source_type_args);
		const container_name =
			target_type.type_args?.length && !target_type.is_array
				? target_type.name
				: (struct?.generic_name ?? "");
		if (!ret_is_array && all_args && all_args.length > 1 && container_name) {
			const copied_args = listed_arg === undefined ? all_args : [all_args[listed_arg]];
			const blocked = copied_args.find((a) => {
				const stored =
					a.name && type_arg_needs_wrapper(container_name, a)
						? wrap_type_arg(container_name, a, status).name
						: a.type_args?.length
							? mono_type_name(a)
							: a.name;
				return type_arg_blocks_copy(a.name, status, stored);
			});
			if (blocked) {
				const shown_args = all_args.map((a) => type_name(a)).join(", ");
				const shown_arg = type_name(blocked);
				add_error(
					status,
					"copy_shares_stored_instances",
					`${container_name}<${shown_args}>.${node.name}() would share the stored ${shown_arg} instances between ` +
						`the source and the copy — each frees them on destroy (a double free). ` +
						`Nomen has no auto-clone: keep one mv ${container_name} and index into it, ` +
						`or rebuild it with fresh instances.`,
					node.start,
				);
				return false;
			}
		}
		const elem_arg = one_elem ? target_type.type_args?.[0] : undefined;
		const source_arg = one_elem && !elem_arg ? struct?.source_type_args?.[0] : undefined;
		// A nullable or array element instantiates the container on its
		// wrapper struct (generic_arg_wrap.ts): the copy story is the wrapper's.
		const arg = elem_arg ?? source_arg;
		const user_arg = arg && written_type(arg);
		const wrapper =
			elem_arg && type_arg_needs_wrapper(container, elem_arg)
				? wrap_type_arg(container, elem_arg, status).name
				: arg && wrapped_type_arg(arg.name)
					? arg.name
					: undefined;
		const elem_name = wrapper ?? elem_arg?.name ?? source_arg?.name;
		const shown = user_arg ? type_name(user_arg) : elem_name;
		if (wrapper && ret_is_array) {
			// The result is the array of the wrapped values (`int[][]`): the
			// native body packs each copied wrapper slot down to its `value`.
			// A nullable element's array stores the same wrapper slots
			// (`int?[]`), so the copied slots ARE the array: no unwrap.
			const inner = wrapped_type_arg(wrapper);
			const slot_array = !!(inner?.is_nullable || inner?.named_type) && !inner.is_array;
			if (!slot_array && !wrapper_unwraps_to_array(wrapper, status.structs)) {
				add_error(
					status,
					"to_array_not_available",
					`${container}<${shown}>.to_array() is not available — its elements can't be copied.`,
					node.start,
				);
				return false;
			}
			if (!slot_array) node.unwrap_to_array = true;
		}
		const elem_mono = elem_name
			? (wrapper ?? mono_type_name(elem_arg ?? new Type(elem_name)))
			: undefined;
		const elem_is_owning_value = elem_mono
			? is_owning_struct_type_requiring_move(new Type(elem_mono), status)
			: false;
		// A `Box<T>` element is cloned per slot (`List.box_clone_at`), so the
		// copy owns its own wrappers. A `string` element gets its own bytes too:
		// `copy()` pushes each slot through the copying store and `to_array()`'s
		// raw body strdups every slot.
		const elem_is_box = is_box_type(elem_name, status.structs);
		// An element struct with its own `copy()` (synthesized, written, or a
		// wrapper's) is copied through it per slot, so the copy owns its own.
		const elem_has_copy = !!element_copy_struct(elem_mono, status.structs);
		if (
			elem_name &&
			elem_name !== "string" &&
			!elem_is_box &&
			!elem_has_copy &&
			(is_owning_ref_type(elem_name, status) || elem_is_owning_value)
		) {
			const result = ret_is_array ? "array" : "copy";
			add_error(
				status,
				"copy_shares_stored_instances",
				`${container}<${shown}>.${node.name}() would share the stored ${shown} instances between ` +
					`the source and the ${result} — ${ret_is_array ? "both free" : "each list frees"} them on destroy (a double free). ` +
					`Nomen has no auto-clone: keep one mv list and index into it, ` +
					`or clone the elements into fresh instances.`,
				node.start,
			);
			return false;
		}
	}

	// An equality search (`List<T>.contains`) guards its body with `T_HAS_EQ`,
	// which folds the search away for an element without `==` — so the call
	// needs `==` on that type argument (eq_guarded_params), whatever the
	// method or container is called.
	const eq_generic = struct?.is_generic
		? struct
		: struct?.generic_name
			? structs_named(status.structs, struct.generic_name).find((s) => s.is_generic)
			: undefined;
	const eq_args = struct?.is_generic ? target_type.type_args : struct?.source_type_args;
	const eq_func = eq_generic?.functions.find(
		(f) => f.name === node.name && f.params.length === func?.params.length,
	);
	if (eq_generic && eq_func && eq_args) {
		for (const index of eq_guarded_params(eq_generic, eq_func)) {
			const elem_name = eq_args[index]?.name;
			if (elem_name && !type_has_equality(elem_name, status.structs, status)) {
				const shown = type_name(written_type(new Type(elem_name)));
				add_error(
					status,
					"elements_not_equatable",
					`${eq_generic.name}<${shown}>.${node.name}() compares elements with '==', which '${shown}' doesn't define — declare '#op_eq' on it or conform it to 'Equatable'`,
					node.start,
				);
				return false;
			}
		}
		// The same for `<` (`List.sort`, guarded with `T_HAS_ORDER`).
		for (const index of eq_guarded_params(eq_generic, eq_func, "ORDER")) {
			const elem_name = eq_args[index]?.name;
			if (elem_name && !type_has_ordering(elem_name, status.structs, status)) {
				const shown = type_name(written_type(new Type(elem_name)));
				add_error(
					status,
					"elements_not_ordered",
					`${eq_generic.name}<${shown}>.${node.name}() compares elements with '<', which '${shown}' doesn't define — declare '#op_cmp' on it, or pass an ordering to 'sort_by'`,
					node.start,
				);
				return false;
			}
		}
	}

	if (struct && is_overloaded(struct, node.name)) {
		node.mangled_name = mangled_label(func, struct.name);
	} else if (struct && target_type.elem && returns_row_element(node.name, status)) {
		// A nested receiver dispatches to the ROW-keyed mono
		// (`Array_Array_int`); the backends otherwise rebuild the symbol
		// from the leaf (`Array_int_first`). A `view T` result is a view of
		// rows (`slice`); any other is one row.
		const returns_view = !!func.return_type?.is_view;
		node.mangled_name = `${struct.name}_${node.name}`;
		node.returns_row = !!func.return_type?.is_array_heap && !returns_view;
		node.nested_slice = returns_view;
	}

	// A `mv out T` method transfers ownership of its result to the caller
	// (it's an owned value, not a borrow). Record that on the node so the
	// borrow checker treats it as non-borrowed and the build anchors it.
	if (func.returns_move) {
		node.owned_return = true;
	}

	// Check for calling a mutating method on a const variable
	// (detected by `ref self` on the first parameter)
	if (func.params[0]?.is_self_param && (func.params[0].is_ref || func.params[0].type?.is_ref)) {
		// Declared field effects (FIELD_EFFECTS.md) rules 2 and 3: when the
		// receiver is rooted at the current function's `ref` parameter, the
		// touched field (or the callee's declared set, for a bare-parameter
		// receiver) must be inside the caller's declared set.
		verify_field_effects_at_receiver_call(target, func, status, node.start);
		// A mutating call on a readonly field (`obj.items.push(x)`), or on a
		// value nested inside one, writes that field from outside its type.
		const readonly_segment = readonly_field_on_path(target, status);
		if (readonly_segment) {
			add_error(
				status,
				"cannot_call_mutating_method_readonly",
				`Cannot call mutating method '${node.name}' on readonly field '${readonly_segment.field}' from outside ${readonly_segment.struct_name}`,
				node.start,
			);
			return false;
		}
		// A mutating call may free or displace the receiver's contents, so every
		// live child-group borrow rooted at this receiver is now stale. Resolve
		// the ultimate owner so field-path receivers (e.g. z.animals.push) and
		// borrows-of-borrows are invalidated transitively.
		const owner = receiver_owner_of(target, status);
		// Hoisted ELEMENT-BORROW receiver temps revert on any mutation they
		// could observe (the copy-semantics guard for the slot-alias hoist):
		// a `ref self` call rooted at the TEMP itself is a chained mutation
		// through the alias (`xs.at(0).tags.push(..)` — its receiver's base
		// name is the temp, which has no StackValue, so `owner` misses it);
		// a call rooted at the container (`xs.pop()`) is a later mutation in
		// the same statement the alias lives in. Both restore the owning
		// temp, so the mutation writes a copy exactly as it did before the
		// hoist aliased the slot.
		const temp_base = value_from_value_node(target);
		const copied_by = element_copy_accessor(target, status);
		if (copied_by) {
			add_error(
				status,
				"cannot_call_mutating_method",
				`Cannot call mutating method '${node.name}' here: ${element_copy_advice(target_type.name, copied_by)}`,
				node.start,
			);
			return false;
		}
		const copied_temp = status.hoisted_element_copies?.get(temp_base);
		if (copied_temp) {
			add_error(
				status,
				"cannot_call_mutating_method_returns",
				`Cannot call mutating method '${node.name}' here: '.${copied_temp}(...)' returns a copy, so the change would be lost; ${
					copied_temp === "get"
						? "use '.get_or_panic(k)' or '.get_or_insert(k, f)', which change the stored value"
						: `borrow the element first ('ref item = container.${copied_temp}(...)') and change that`
				}`,
				node.start,
			);
			return false;
		}
		if (status.hoisted_element_borrows?.has(temp_base)) {
			// A chained mutation through the element (`m.get_or_panic(k).push(x)`,
			// `xs.at(0).tags.push(t)`) writes the slot in place, exactly like
			// `ref v = m.get_or_panic(k); v.push(x)`: keep the alias and pin it
			// (drop it from the revertible set), so no later mutation of the
			// container turns it back into a copy that drops the write.
			status.hoisted_element_borrows.delete(temp_base);
		} else if (owner) {
			revert_hoisted_element_borrows(status, owner);
		}
		if (target.node_type === "value") {
			const target_name = (target as ValueNode).value;
			// Skip 'self' — ref self methods can be called on self within other ref self methods
			if (target_name !== "self") {
				// R3: a frozen root (borrowed by a spawned task until the
				// `async` block exits) cannot be mutated — a `ref self` call
				// writes the storage the task is reading. EXCEPT a protected
				// slot (STRUCT_PLAN_3 N4): the methods of an Atomic, a lock
				// or a channel are the sanctioned mutation path through a
				// borrowed capture.
				if (!is_self_synchronised(target_type, status)) {
					enforce_root_not_frozen(target_name, status, node.start, []);
				}
				// Record that this local is mutated through a ref-self call,
				// so the warning pass doesn't recommend `const` for it — and
				// through a `ref` alias, the SOURCE binding's instance is the
				// one being written, so it must stay `var` too.
				status.mutated_local_names?.add(target_name);
				const decl = status.values.findLast((v) => v.name === target_name);
				if (decl?.ref_source) {
					status.mutated_local_names?.add(decl.ref_source);
				}
				if (decl?.declaration === "const" && !decl?.type?.is_ref) {
					add_error(status, "update_const", `Update to const: ${target_name}`, node.start);
					return false;
				}
			}
		} else if (owner) {
			// R3: a field-path receiver (`z.animals.push(...)`) mutates the
			// ROOT variable's storage — frozen roots stay const.
			if (!is_self_synchronised(target_type, status)) {
				enforce_root_not_frozen(owner, status, node.start, root_and_path_of(target)?.path);
			}
			// The call writes the root variable's storage, so the warning pass
			// must not recommend `const` for it (nor for a `ref` alias's source).
			status.mutated_local_names?.add(owner);
			const owner_decl = status.values.findLast((v) => v.name === owner);
			if (owner_decl?.ref_source) {
				status.mutated_local_names?.add(owner_decl.ref_source);
			}
		}
		// A path through storage a const local, a plain parameter or plain
		// `self` owns (`q.m.set(...)`, `q.items.at(i).set(…)`) writes it, exactly
		// like `q.set(...)`.
		if (!target_type.is_const_ref && reject_read_only_change(target, status, node.start)) {
			return false;
		}
		// Deep-const: a mutating (`ref self`) method cannot be dispatched on a
		// const_ref receiver — one obtained by extracting a class element from
		// a const source (e.g. `const_list.at(0).push(...)`). The bare-name
		// case above only catches direct const locals; this catches chained
		// and extracted const references. See FOLLOWUP.md "Deep-const".
		if (target_type.is_const_ref) {
			add_error(
				status,
				"cannot_call_mutating_method_const",
				`Cannot call mutating method '${node.name}' on a const reference`,
				node.start,
			);
			return false;
		}
		// (`self.reset()` ends what the method borrowed from `self`, too.)
		const changed = owner ?? (root_and_path_of(target)?.root === "self" ? "self" : undefined);
		if (changed && !keeps_element_borrows(target_type.name, func, status)) {
			// Field-scoped invalidation (FIELD_EFFECTS.md): a mutator call on a
			// field-path receiver (`z.animals.push(…)`) is confined under that
			// field of the root — the callee cannot name the root — so only
			// borrows taken through the first path segment die. A bare-variable
			// receiver uses the callee's declared set (wildcard = whole owner,
			// today's behavior when the method declares no clause).
			const receiver_path = root_and_path_of(target);
			const fields =
				receiver_path && receiver_path.path.length
					? [receiver_path.path[0]]
					: func.params[0]?.field_set;
			// Modeled place effect (the exact-length model's sibling): an
			// `Indexable<T>` conformer's slot writers (the trait's `ref self`
			// methods: `set` and its checked twin `set_or_panic`) displace
			// exactly the slot `i` — no realloc, no shift — so an element
			// borrow whose stamped place is provably disjoint from the call's
			// index survives the call. Everything else (unindexed stamps,
			// non-element borrows) keeps the declared-set behavior.
			const through = receiver_path?.path.length ? receiver_path.root : undefined;
			if (is_indexable_slot_write(target_type.name, func.name, status)) {
				const place = {
					via_prefix: receiver_path ? receiver_path.path.join(".") : "",
					index: place_index_arg(node),
				};
				invalidate_borrows_of(status, changed, fields, place, through);
			} else {
				invalidate_borrows_of(status, changed, fields, undefined, through);
			}
		}
	}

	// Forward-reference fix: a non-generic struct method with an *inferred*
	// return type gets that type only when its body is checked. If the struct
	// is defined textually after this call (always true for library structs,
	// whose source is appended after user code), the body hasn't been checked
	// yet and the return type is unknown. Infer it now by checking just the
	// body in a throwaway cloned status -- this only sets func.return_type on
	// the node; it does not mark the function checked or otherwise disturb the
	// main check/build flow (generic structs are handled by monomorphization).
	if (
		struct &&
		struct.type_params.length === 0 &&
		func &&
		!func.return_type.name &&
		function_returns_value(func)
	) {
		infer_return_type(func, status);
	}

	// Forward-reference fix, annotated form: a non-generic method whose
	// declared return type is a GENERIC ENUM (`out Result<bool, FileError>`)
	// carries the raw `Result<...>` annotation until its defining struct is
	// checked — which may be after this call site (library structs are
	// appended after user code). Instantiate it now so callers see the
	// monomorphized name; the rewrite is deterministic and idempotent (the
	// mono is reused once the signature's own check runs).
	if (
		func &&
		!func.is_generic &&
		func.return_type?.type_args?.length &&
		status.enums.findLast((e) => e.name === func!.return_type!.name)?.is_generic
	) {
		instantiate_generic_type(func.return_type, status);
	}

	// A generic method (`func map<U> = (self, ...)`) specializes per call:
	// its own type parameters bind from the call, and the clone is checked
	// as an ordinary method of the struct.
	// Named arguments go into parameter order before a generic method's type
	// arguments are inferred from them.
	if (func && !bind_named_args(node, func, status)) return false;
	if (func && func.type_params.length > 0 && struct) {
		// A generic STATIC on a bare generic struct (`Task.race(a, b)`):
		// the template is never emitted, so the specialization goes onto a
		// concrete mono, whose own copy of the method carries the template
		// substitution. The backends emit the call under the struct that
		// owns the resolved clone.
		let owner = struct;
		let method = func;
		if (struct.is_generic && !func.params[0]?.is_self_param && status.type_params.length === 0) {
			const mono = static_owner_mono(struct, status);
			// The mono's copy of THIS template (overloads share a name).
			const mono_method =
				mono?.functions.find((f) => f.method_template?.func === func) ??
				mono?.functions.find(
					(f) =>
						f.name === func!.name &&
						f.type_params.length > 0 &&
						f.params.length === func!.params.length,
				);
			if (mono && mono_method) {
				owner = mono;
				method = mono_method;
			}
		}
		const specialized = specialize_method(method, owner, node, status);
		if (!specialized) return false;
		if (specialized === "defer") {
			// Inside a generic body: check against the template, with the
			// method's parameters standing in as unbound type parameters.
			const before = status.type_params.length;
			status.type_params.push(...func.type_params);
			const ok = check_function_call(
				node,
				status,
				func,
				target_type,
				value_from_value_node(target),
				expr_to_string(target, status),
				target,
			);
			status.type_params.length = before;
			return ok;
		}
		func = specialized;
		node.name = specialized.name;
		// The clone has a name of its own: it isn't one of the overloads
		// sharing the source name.
		node.mangled_name = undefined;
	}

	const result = check_function_call(
		node,
		status,
		func,
		target_type,
		value_from_value_node(target),
		expr_to_string(target, status),
		target,
	);

	// Convert Array struct return type back to array type for array method calls.
	// Also carry a literal length derived from the call's return contract
	// (`out Array<T>: out.length == N`) onto the result type, so the build's
	// inline to_string/n paths fire (they unroll a literal element count and
	// only engage when the array type has a known `.length`). The contract
	// may be arithmetic over the operands' literal lengths (`copy`, `add` /
	// `+`), which check_function_call evaluates (collect_return_length).
	if (result && node.type) {
		const return_is_array_struct =
			node.type.name === "Array" || node.type.name?.startsWith("Array_");
		const return_is_array_type = node.type.is_array;
		if (return_is_array_struct || return_is_array_type) {
			if (return_is_array_struct) {
				// Determine element type: from target array, from explicit type_args, from mono name, or from return type_args
				const elem_type = target_type.is_array
					? target_type
					: target.node_type === "value" && (target as ValueNode).type_args?.length
						? (target as ValueNode).type_args![0]
						: node.type.name.startsWith("Array_")
							? new Type(node.type.name.slice(6))
							: node.type.type_args?.length
								? node.type.type_args[0]
								: undefined;
				// Flatten a generic element to its mono name (the parse-time
				// `Array<T>`/`T[]` spellings do the same): every
				// `"Array_" + elem` site then keys one mono (`Box_Cell`, not
				// bare `Box` whose args would be lost here).
				const elem_name = elem_type
					? elem_type.type_args?.length
						? mono_type_name(elem_type)
						: elem_type.name
					: "";
				if (elem_name) {
					node.type = new Type(elem_name);
					node.type.is_array = true;
					// The value is an `Array<T>` struct (heap `struct Array_<T>*`
					// with a length header), not a raw `T[]` stack array — mark it
					// so the build's array_struct_name gate and the call-site
					// forwarding treat it as the heap struct deterministically.
					node.type.is_array_heap = true;
				}
			} else if (node.inferred_array_length) {
				// Already in internal array form (e.g. Type("char", is_array=true)).
				// Clone so we don't mutate the shared monomorphized return_type.
				const t = node.type;
				node.type = new Type(t.name, t.is_static, t.is_array, t.length);
				// An `out Array<T>` result stays a heap array (`Array<int>.with`).
				if (t.storage_kind === "heap_array") node.type.storage_kind = "heap_array";
				node.type.is_ref = t.is_ref;
				node.type.type_args = t.type_args;
			}
			if (node.inferred_array_length && node.type.is_array) {
				node.type.length = new ValueNode(-1, node.inferred_array_length, new Type("int"));
			}
			// Materialize the `Array_<elem>` mono for a heap-array result: a raw
			// library body (`List.to_array`) returns one without naming it.
			if (node.type.is_array && !node.type.elem && node.type.storage_kind === "heap_array") {
				const heap = new Type(node.type.name);
				heap.is_array = true;
				heap.is_array_heap = true;
				// Only a concrete struct element: a bare receiver's result
				// (`Array.with`) is still typed on the type parameter here.
				const name = node.type.name;
				if (structs_named(status.structs, name).some((s) => !s.is_generic)) {
					instantiate_generic_type(heap, status);
				}
			}
			// `to_array()` of a wrapped element: the array of the wrapped values.
			if (node.unwrap_to_array && wrapped_type_arg(node.type.name)) {
				node.type = unwrapped_array_type(node.type.name);
				const leaf_name = node.type.name;
				for (let level: Type | undefined = node.type; level; level = level.elem) {
					if (!structs_named(status.structs, leaf_name).some((s) => !s.is_generic)) break;
					const leaf = new Type(level.name);
					leaf.is_array = true;
					leaf.is_array_heap = true;
					instantiate_generic_type(leaf, status);
				}
			}
			// `copy()` of a nested array returns the same nesting (a fresh
			// heap buffer at every level): the backends copy each row level
			// (deep_array_copy) and the result's cleanup walks the rows.
			if (node.name === "copy" && target_type.elem && node.type.is_array) {
				const copied = clone_type(node.type);
				copied.storage_kind = "heap_array";
				copied.length = undefined;
				copied.elem = clone_type(target_type.elem);
				node.type = copied;
				node.deep_array_copy = true;
			}
		}
	}
	// `slice` of an array views its elements (`view string` over a string
	// array holds strings, not a string's chars).
	if (result && node.name === "slice" && target_type.is_array && node.type?.is_view) {
		node.type = clone_type(node.type);
		node.type.view_of_elements = true;
	}
	// `slice` of a nested array: a view of its rows (the row-keyed mono's
	// (ptr, len) over the row slots), whose `.at` reads a borrowed row.
	if (result && node.nested_slice && target_type.elem) {
		const view = new Type(target_type.name);
		view.is_view = true;
		view.view_of_elements = true;
		view.type_args = target_type.type_args;
		view.elem = clone_type(target_type.elem);
		node.type = view;
	}

	return result;
}

/** The literal length of a flat array type (`int[3]`, `[1, 2, 3]`), if known. */
/** Whether any node in `node`'s tree is an `mv` transfer. */
function contains_move(node: BaseNode): boolean {
	const seen = new Set<object>();
	const visit = (value: unknown): boolean => {
		if (!value || typeof value !== "object" || seen.has(value)) return false;
		seen.add(value);
		if (Array.isArray(value)) return value.some(visit);
		const n = value as Record<string, unknown>;
		if ("node_type" in n && n.is_moved === true) return true;
		return Object.entries(n).some(([k, v]) => k !== "type" && visit(v));
	};
	return visit(node);
}

/**
 * The index argument of a modeled single-slot mutator call (`set(i, …)` —
 * an access call's params exclude the receiver, so params[0] IS the index),
 * resolved through the hoisted-argument temps the call may have introduced
 * (an `allocations` record's initializer is the original expression).
 * Returns the node as written when no hoist applies.
 */
function place_index_arg(node: AccessFunctionCallNode): BaseNode | undefined {
	let arg = node.params[0];
	if (!arg) return undefined;
	if (arg.node_type === "value") {
		const name = (arg as ValueNode).value;
		const hoisted = ((node.allocations ?? []) as { name?: string; value?: BaseNode }[]).findLast(
			(d) => d.name === name,
		);
		if (hoisted?.value) arg = hoisted.value;
	}
	return arg;
}

// Infer a function's return type by scanning its body for return statements
// and resolving the return value's type directly from the AST. This avoids
// calling check_block_node / check_function_call which mutate shared AST nodes
// (e.g. replacing params with _param_N ValueNodes), causing "Unknown value"
// errors when the main check later processes the same body.
function infer_return_type(func: FunctionNode, status: CheckStatus) {
	// Collect local variable types from the body so we can resolve return
	// expressions that reference locals (e.g. `return idx` where idx was
	// declared as `var int idx = ...` earlier in the body).
	const locals = collect_local_vars(func);
	for (const child of func.statements) {
		const rt = resolve_return_type_from_node(child, func, locals, status);
		if (rt) {
			func.return_type = rt;
			return;
		}
	}
}

function collect_local_vars(func: FunctionNode): Map<string, Type> {
	const locals = new Map<string, Type>();
	for (const child of func.statements) {
		collect_vars_from_node(child, locals);
	}
	return locals;
}

function collect_vars_from_node(node: BaseNode, locals: Map<string, Type>) {
	if (node.node_type === "declare") {
		const decl = node as DeclarationNode;
		if (decl.type?.name) {
			locals.set(decl.name, decl.type);
		}
	}
	for (const val of Object.values(node)) {
		if (Array.isArray(val)) {
			for (const item of val) {
				if (item && typeof item === "object" && "node_type" in item) {
					collect_vars_from_node(item as BaseNode, locals);
				}
			}
		} else if (val && typeof val === "object" && "node_type" in val) {
			collect_vars_from_node(val as BaseNode, locals);
		}
	}
}

function resolve_return_type_from_node(
	node: BaseNode,
	func: FunctionNode,
	locals: Map<string, Type>,
	status: CheckStatus,
): Type | null {
	if (node.node_type === "return") {
		const ret = node as { value?: BaseNode };
		if (ret.value) {
			return resolve_type_from_expr(ret.value, func, status, locals);
		}
		return null;
	}
	// Recurse into child nodes that might contain return statements
	for (const val of Object.values(node)) {
		if (Array.isArray(val)) {
			for (const item of val) {
				if (item && typeof item === "object" && "node_type" in item) {
					const rt = resolve_return_type_from_node(item as BaseNode, func, locals, status);
					if (rt) return rt;
				}
			}
		} else if (val && typeof val === "object" && "node_type" in val) {
			const rt = resolve_return_type_from_node(val as BaseNode, func, locals, status);
			if (rt) return rt;
		}
	}
	return null;
}

function resolve_type_from_expr(
	node: BaseNode,
	func: FunctionNode,
	status: CheckStatus,
	locals?: Map<string, Type>,
): Type | null {
	if (node.node_type === "value") {
		const val = node as ValueNode;
		// Look up in function params
		for (const param of func.params ?? []) {
			if (param.name === val.value) {
				return param.type;
			}
		}
		// Look up in local variables
		if (locals?.has(val.value)) {
			return locals.get(val.value)!;
		}
		// Look up in local values
		const decl = status.values.findLast((v) => v.name === val.value);
		if (decl) return decl.type;
	}
	if (node.node_type === "access") {
		const access = node as AccessNode;
		if (access.access.node_type === "access_field") {
			const target_type = resolve_type_from_expr(access.target, func, status, locals);
			if (target_type?.name) {
				const struct = structs_named(status.structs, target_type.name).at(0);
				const field = struct?.fields.find(
					(f) => f.name === (access.access as AccessFieldNode).name,
				);
				if (field) return field.type;
			}
		}
	}
	return null;
}

// `returns_value(func)`, once per function: it runs for every call to a
// method without a declared return type (void methods included), and its walk
// follows every node-valued field — resolved-function links included — so
// uncached it re-walked far beyond the body at every call site, a large
// share of the check time for a program with many such calls.
const returns_value_cache = new WeakMap<BaseNode, boolean>();
function function_returns_value(func: BaseNode): boolean {
	let result = returns_value_cache.get(func);
	if (result === undefined) {
		result = returns_value(func);
		returns_value_cache.set(func, result);
	}
	return result;
}

// Whether a function body contains a `return <value>` statement (i.e. it has
// an inferred return type to discover). Bare `return` / void functions have no
// return type to infer, so we leave them alone. A visited set guards against
// back-references (e.g. a node's `scope` pointing to the mv struct, which
// in turn holds this function).
function returns_value(node: BaseNode, visited: Set<BaseNode> = new Set()): boolean {
	if (visited.has(node)) {
		return false;
	}
	visited.add(node);
	if (node.node_type === "return") {
		return !!(node as { value?: BaseNode }).value;
	}
	for (const val of Object.values(node)) {
		if (Array.isArray(val)) {
			for (const item of val) {
				if (
					item &&
					typeof item === "object" &&
					"node_type" in item &&
					returns_value(item as BaseNode, visited)
				) {
					return true;
				}
			}
		} else if (val && typeof val === "object" && "node_type" in val) {
			if (returns_value(val as BaseNode, visited)) {
				return true;
			}
		}
	}
	return false;
}

/**
 * Check a `name.start(Thread(fn(args)))` escape-hatch call. The single
 * parameter is the compiler-special Thread constructor wrapping the call to
 * spawn; checking the wrapped call resolves the function, matches argument
 * types, and computes the return type. Enforces Sendable on every argument
 * and types the expression as `Task<T>`. See ASYNC.md and ASYNC.md.
 */
function check_nursery_spawn(node: AccessFunctionCallNode, status: CheckStatus): boolean {
	if (node.params.length !== 1) {
		add_error(
			status,
			"nursery_start_needs_thread",
			"nursery.start expects Thread(fn(args)), e.g. .start(Thread(work(n)))",
			node.start,
		);
		return false;
	}
	const ctor = node.params[0] as FunctionCallNode;
	// The escape hatch's params are not pre-checked — check the Thread
	// constructor here (this runs check_magic_ctor: the unevaluated-call
	// form, or the Phase 3c function-value form — a lambda literal or a
	// moved func-typed local; CLOSURE.md Phase 3c).
	if (ctor.node_type !== "func_call" || !check_function_call_node(ctor, status)) {
		add_error(
			status,
			"nursery_start_needs_thread",
			"nursery.start expects Thread(fn(args)), e.g. .start(Thread(work(n)))",
			ctor.start,
		);
		return false;
	}
	if (!ctor.is_thread_ctor) {
		add_error(
			status,
			"nursery_start_needs_thread",
			"nursery.start expects Thread(fn(args)), e.g. .start(Thread(work(n)))",
			ctor.start,
		);
		return false;
	}

	// Type the expression as Task<T> where T is the spawned function's return
	// type (uint64 for void functions — the result slot exists but is unused).
	// T rides the construction's type args for both forms; the Sendable
	// validation ran inside the constructor (packed args, or captures).
	const result_type_arg = ctor.type?.type_args?.[0] ?? new Type("uint64");
	const task_type = new Type("Task");
	task_type.type_args = [result_type_arg];
	node.function_return_type = ctor.function_return_type ?? new Type(result_type_arg.name);
	node.type = task_type;
	node.is_nursery_spawn = true;
	// The Task a nursery.start yields is a fresh heap allocation (not a
	// borrow), so a capturing declaration owns and must free it. Without
	// this, the declaration would be treated as a class alias and leak.
	node.owned_return = true;

	// Trigger monomorphization of Task<T> so the struct body is emitted.
	const task_struct = structs_named(status.structs, "Task").at(0);
	if (task_struct && task_struct.type_params.length > 0) {
		monomorphize(task_struct, [result_type_arg], status);
	}

	return true;
}

/**
 * The row value of a nested `g.set(i, row)`, checked against the row type
 * and made a HEAP row buffer the store can deep-copy from: an array literal
 * is hoisted as a heap literal and a stack-array variable as a heap copy
 * (both freed at scope exit); a heap row (variable, field, row read) passes
 * through. Undefined (with an error) when the value is not a row.
 */
function hoist_row_value(
	value: BaseNode,
	row_type: Type,
	status: CheckStatus,
): BaseNode | undefined {
	status.expected_type = row_type;
	check_node(value, status);
	status.expected_type = undefined;
	const value_type = type_from_value_node(value, status);
	if (
		!value_type?.is_array ||
		value_type.name !== row_type.name ||
		!!value_type.elem !== !!row_type.elem
	) {
		add_error(
			status,
			"type_mismatch_param_expected_row",
			`Type mismatch in param: ${value_type?.name ?? "?"} (expected a row of ${row_type.name})`,
			value.start,
		);
		return undefined;
	}
	const heap_type = clone_type(row_type);
	heap_type.storage_kind = "heap_array";
	heap_type.length = undefined;
	const is_stack_var = value.node_type === "value" && value_type.storage_kind === "stack_array";
	if (!is_stack_var && value.node_type !== "array") return value;
	const name = `_param_${status.var_name_counter.value++}`;
	// A NESTED literal is heap-built at every level already (a plain
	// declaration, like `const r = [[1], [2]]`); a flat one needs the heap
	// literal form.
	const decl_type = value.node_type === "array" && row_type.elem ? value_type : heap_type;
	const decl = new DeclarationNode(value.start, "private", "const", name, decl_type, value);
	if (is_stack_var) {
		decl.is_heap_array_copy = true;
	} else if (!row_type.elem) {
		decl.is_heap_array_literal = true;
	}
	status.allocations.push(decl);
	return new ValueNode(value.start, name, decl_type);
}

/**
 * `Array<Array<T>>.with(row, n)`: `n` independent rows, each a deep copy
 * of `row` (the library mono would store the one seed pointer in every
 * slot). The backends lower it inline (`nested_with`); the result is a
 * nested heap array whose cleanup walks the rows.
 */
/**
 * The result type of an UNCHECKED built-in operator expression, read off its
 * operator and operand types without checking anything (checking a copy
 * leaves state behind — hoisted literal temps, move/ownership facts).
 * Comparisons and logic give `bool`; `??` / `!!` give the left side's
 * non-null type; arithmetic, bitwise and unary minus give the operands'
 * type, with `string` winning a `+` and a typed side winning over a bare
 * numeric literal (which adapts to it). Anything else — an operand that is
 * a call, a struct (whose custom operator may return any type), or an
 * operand with no type yet — is undefined, never a guess.
 */
function builtin_op_result_type(node: BaseNode, status: CheckStatus): Type | undefined {
	const bare = ungroup(node);
	if (bare.node_type === "value") {
		const t = type_from_value_node(bare, status);
		if (!t.name || t.name === "null" || t.is_array) return undefined;
		if (t.name !== "string" && !is_scalar_type(t.name)) return undefined;
		return t;
	}
	if (bare.node_type !== "op") return undefined;
	const op = bare as OperationNode;
	switch (op.op) {
		case "==":
		case "!=":
		case ">":
		case ">=":
		case "<":
		case "<=":
		case "&&":
		case "||":
		case "!":
			return new Type("bool");
		case "??":
		case "!!": {
			const left = builtin_op_result_type(op.left_value, status);
			if (!left) return undefined;
			const t = new Type(left.name);
			t.type_args = left.type_args;
			return t;
		}
		case "u-":
			return builtin_op_result_type(op.right_value, status);
	}
	const left = builtin_op_result_type(op.left_value, status);
	const right = builtin_op_result_type(op.right_value, status);
	if (!left || !right) return undefined;
	if (op.op === "+" && (left.name === "string" || right.name === "string")) {
		return new Type("string");
	}
	if (left.name === "string" || right.name === "string") return undefined;
	if (is_numeric_literal(op.left_value) && !is_numeric_literal(op.right_value)) return right;
	return left;
}

/** A bare numeric literal (`2`, `0.5`), whose type adapts to the other side. */
function is_numeric_literal(node: BaseNode): boolean {
	const bare = ungroup(node);
	return bare.node_type === "value" && /^[0-9]/.test((bare as ValueNode).value);
}

function check_nested_with(
	node: AccessFunctionCallNode,
	row_arg: Type,
	status: CheckStatus,
): boolean {
	if (node.params.length !== 2) {
		add_error(status, "array_expects_value", `Array.with expects a value and a count`, node.start);
		return false;
	}
	const row = clone_type(row_arg);
	row.storage_kind = "heap_array";
	row.length = undefined;
	// The inline lowering spells every level's buffer (`struct Array_<leaf>`),
	// so make sure the leaf mono exists even when no flat `Array<leaf>` does.
	for (let level: Type | undefined = row; level; level = level.elem) {
		instantiate_generic_type(level, status);
	}
	const value = hoist_row_value(node.params[0], row, status);
	if (!value) return false;
	status.expected_type = new Type("int");
	check_node(node.params[1], status);
	status.expected_type = undefined;
	const count_type = type_from_value_node(node.params[1], status);
	if (count_type?.name && !is_integerish_name(count_type.name)) {
		add_error(
			status,
			"type_mismatch_param_expected_int",
			`Type mismatch in param: ${count_type.name} (expected int)`,
			node.params[1].start,
		);
		return false;
	}
	node.params[0] = value;
	const result = new Type(row.name);
	result.storage_kind = "heap_array";
	result.elem = row;
	// A literal count gives the result a known length, like the flat
	// `with`'s `out.length == count` contract (so `.slice` bounds verify).
	if (node.params[1].node_type === "value" && /^\d+$/.test((node.params[1] as ValueNode).value)) {
		result.length = new ValueNode(-1, (node.params[1] as ValueNode).value, new Type("int"));
	}
	node.type = result;
	node.nested_with = true;
	node.owned_return = true;
	return true;
}

function is_integerish_name(name: string): boolean {
	return /^u?int(8|16|32|64)?$/.test(name);
}

/**
 * Whether the `Array` method `name` returns its element `T` (`T`, `T?`, or
 * `view T`) — read from the generic declaration's return type. On a NESTED
 * receiver (`Array<Array<int>>`) that element is a ROW, so the call
 * dispatches to the row-keyed mono (`Array_Array_int`, whose `T` is the
 * row; docs/ARRAY_NESTED_MONO.md): `first`, `at_end`, the `at_or*` family,
 * `slice`. (`at` and `set` lower inline before this point; methods
 * returning `Array<T>` keep their deep-copy paths.)
 */
function returns_row_element(name: string, status: CheckStatus): boolean {
	const array = structs_named(status.structs, "Array").find((s) => s.type_params.length === 1);
	const elem = array?.type_params[0];
	const func = array?.functions.find(
		(f) => f.name === name && f.params.some((p) => p.is_self_param),
	);
	const ret = func?.return_type;
	return !!elem && ret?.name === elem && !ret.is_array;
}

/** The generic spelling of a nested array's row type (`Array<int>`,
 *  `Array<Array<int>>`, …) for monomorphizing `Array` on it. */
function row_generic_type(row: Type): Type {
	const inner = row.elem ? row_generic_type(row.elem) : new Type(row.name);
	if (!row.elem) inner.type_args = row.type_args;
	const generic = new Type("Array");
	generic.type_args = [inner];
	return generic;
}

/**
 * A nested enum renamed to a scope-unique label (assign_type_label in
 * check_block_node) is still spelled by its source name at a case's receiver
 * (`Attempt` in `Attempt.ok` / `Attempt.fail(n)`). Point the receiver at the
 * label, so build paths that look the enum up by name find THIS enum — not a
 * same-named enum in another function, and not nothing (which sized the value
 * as a bare 8-byte tag and overran the frame).
 */
function relabel_enum_receiver(
	target: BaseNode,
	enum_node: import("../nodes/EnumNode.ts").default,
): void {
	if (target.node_type !== "value" || enum_node.source_name === undefined) return;
	const value = target as ValueNode;
	if (value.value === enum_node.source_name) value.value = enum_node.name;
}

/**
 * A generic trait's method through a receiver typed with concrete arguments
 * (`Maker<int>`): a signature-only copy with the trait's type parameters
 * bound (`out T` -> `out int`, `out Box<T>` -> `out Box<int>`), memoized per
 * binding on the trait method. The body never runs through this copy —
 * dispatch goes through the vtable by name — so only the signature is
 * substituted. Unchanged when the trait isn't generic or the receiver names
 * no (concrete) arguments.
 */
function bind_generic_trait_method(
	func: FunctionNode,
	trait: { type_params?: string[] },
	receiver: Type,
	status: CheckStatus,
): FunctionNode {
	const params = trait.type_params ?? [];
	const args = receiver.type_args ?? [];
	if (!params.length || args.length !== params.length) return func;
	if (args.some((a) => !a.name || status.type_params.includes(a.name))) return func;
	const substitution = new Map<string, string>();
	params.forEach((p, i) => substitution.set(p, flatten_nested_generic_arg(args[i], status).name));
	const key = params.map((p) => substitution.get(p)).join(",");
	const cache = (bound_trait_methods.get(func) ?? new Map<string, FunctionNode>()) as Map<
		string,
		FunctionNode
	>;
	bound_trait_methods.set(func, cache);
	const cached = cache.get(key);
	if (cached) return cached;
	const bound = Object.assign(Object.create(Object.getPrototypeOf(func)), func) as FunctionNode;
	bound.params = func.params.map((p) => {
		const copy = clone_node(p) as typeof p;
		substitute_param_signature(copy, substitution);
		return copy;
	});
	if (func.return_type?.name) {
		bound.return_type = substitute_type(func.return_type, substitution);
		instantiate_generic_type(bound.return_type, status);
	}
	cache.set(key, bound);
	return bound;
}

const bound_trait_methods = new WeakMap<FunctionNode, Map<string, FunctionNode>>();

/** The type parameter a hash table's method lists (`keys` on `Map<TK, TV>`
 *  returns `List<TK>`: 0), or undefined when it returns no such list. */
function listed_type_param(
	struct: StructNode,
	name: string,
	status: CheckStatus,
): number | undefined {
	const generic = struct.generic_name
		? structs_named(status.structs, struct.generic_name).find((s) => s.is_generic)
		: struct;
	const ret = generic?.functions.find((f) => f.name === name)?.return_type;
	if (ret?.name !== "List") return undefined;
	const index = generic!.type_params.indexOf(ret.type_args?.[0]?.name ?? "");
	return index >= 0 ? index : undefined;
}

/** Whether `node` makes a string nothing else holds, or may do. */
function makes_string(node: BaseNode, type: Type): boolean {
	if (type.name !== "string" || type.is_view || type.is_array) return false;
	const value = ungroup(node);
	return (
		value.node_type === "op" ||
		value.node_type === "func_call" ||
		(value.node_type === "access" && (value as AccessNode).access.node_type === "access_func")
	);
}
