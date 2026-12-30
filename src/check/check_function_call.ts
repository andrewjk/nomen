import add_error from "../add_error.ts";
import { is_branch_expression } from "../build_common/branching_join.ts";
import { struct_needs_destroy } from "../build_common/destroy_analysis.ts";
import { direct_string_fields } from "../build_common/has_string_fields.ts";
import {
	in_place_arg_tree_ok,
	in_place_element_ok,
	in_place_receiver_path,
	value_use_count,
} from "../build_common/in_place_push.ts";
import { is_fixed_array } from "../build_common/layout.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import string_literal_length from "../build_common/string_literal_length.ts";
import { param_is_string_transfer } from "../build_common/string_transfer.ts";
import { structs_named } from "../build_common/structs_named.ts";
import built_in_types, { is_int_type } from "../built_in_types.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import clone_node, { clone_type } from "../nodes/clone_node.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import { expression_to_source } from "../nodes/expression_to_source.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import type GroupedNode from "../nodes/GroupedNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import ParameterNode from "../nodes/ParameterNode.ts";
import { demand_body, set_resolved_function } from "../nodes/set_resolved_function.ts";
import StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { substitute_type } from "./check_function_call_node.ts";
import { instantiate_generic_type } from "./check_function_call_node.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import type StackValue from "./StackValue.ts";
import {
	check_receiver_constraints,
	check_ref_argument_constraints,
	receiver_constraints,
} from "./utils/assigned_constraint.ts";
import { terms_of } from "./utils/assigned_constraint.ts";
import {
	can_hold_async_scoped,
	declared_outside_block,
	holds_async_scoped,
	root_name,
} from "./utils/async_scoped_escape.ts";
import {
	borrow_depth_of,
	downgrade_place_stamps,
	invalidate_borrows_of,
	receiver_owner_of,
	revert_hoisted_element_borrows,
} from "./utils/borrow.ts";
import { is_box_type } from "./utils/box.ts";
import { is_lookup_key } from "./utils/call_borrows.ts";
import { value_owns_closure } from "./utils/captures.ts";
import check_func_argument_signature from "./utils/check_func_argument_signature.ts";
import check_merged_missing_return from "./utils/check_merged_missing_return.ts";
import check_type_and_value_match from "./utils/check_type_and_value_match.ts";
import { is_checked_operand } from "./utils/checked_operands.ts";
import { read_constructed } from "./utils/constructed.ts";
import { array_elements_copyable } from "./utils/copy_synthesis.ts";
import { add_declared_facts } from "./utils/declared_facts.ts";
import { container_accessor_call } from "./utils/element_copy.ts";
import { enumerable_shape_of } from "./utils/enumerable.ts";
import {
	calls,
	can_save,
	keep_arguments_first,
	keep_values_first,
	writes_place,
} from "./utils/eval_order.ts";
import evaluate_const_condition, {
	evaluate_numeric_or_bool,
} from "./utils/evaluate_const_condition.ts";
import { root_and_path_of, verify_field_effects_at_ref_arg } from "./utils/field_effects.ts";
import {
	apply_bounds,
	collect_return_bounds,
	collect_return_length,
	numeric_interval,
	path_to_node,
	record_buffer_cap,
	lookup_buffer_cap,
	substitute_constraint,
	invalidate_token_facts,
	apply_length_effects,
	forget_known_path_value,
	forget_scalar_facts,
	string_to_node,
	int_literal,
} from "./utils/flow_bounds.ts";
import { coercion_value } from "./utils/fold_int_constant.ts";
import check_format_spec_arg from "./utils/format_spec_arg.ts";
import { functions_named } from "./utils/functions_named.ts";
import {
	stamp_null_wrapper,
	take_lambda_param_types,
	wrap_func_argument,
	wrap_generic_call_args,
	wrap_type_arg,
} from "./utils/generic_arg_wrap.ts";
import {
	check_global_arguments,
	check_relock,
	forget_globals_after_call,
} from "./utils/global_facts.ts";
import { is_owned_array_call, stack_array_buffer_eligible } from "./utils/hoist_array_temp.ts";
import { bumped_count_field, conforms_to, implements_trait_method } from "./utils/indexable.ts";
import {
	borrow_interp_string_args,
	build_interp_name,
	interp_arg_rewrite,
	is_interp_name,
	parse_interp_name,
} from "./utils/interp_arg_kinds.ts";
import is_visible from "./utils/is_visible.ts";
import { lift_literal_arms } from "./utils/lift_literals.ts";
import proves_linearly from "./utils/linear_proof.ts";
import { literal_array_length, literal_length_of } from "./utils/literal_length.ts";
import materialize_type from "./utils/materialize_type.ts";
import { may_store_param } from "./utils/may_store_param.ts";
import { is_moved, move_variable } from "./utils/moved_variables.ts";
import { report_dropped_temporary } from "./utils/must_end.ts";
import bind_named_args from "./utils/named_args.ts";
import {
	accessor_context,
	decl_is_builtin_scoped,
	decl_namespace,
	report_not_imported,
	user_type_name,
} from "./utils/namespaces.ts";
import { overflow_note } from "./utils/overflow.ts";
import {
	borrowed_param_transfer_error,
	borrowed_whole_move_error,
	enclosing_param_or_self,
	enclosing_function_param,
	is_class_type,
	is_owning_ref_type,
	is_owning_struct_type,
	is_owning_struct_type_requiring_move,
	is_pass_by_value_owning_struct,
	type_owns_heap,
} from "./utils/ownership.ts";
import { check_param_aliasing, place_of } from "./utils/param_aliasing.ts";
import { check_partial_move } from "./utils/partial_moves.ts";
import proof_note from "./utils/proof_note.ts";
import { reject_read_only_change } from "./utils/read_only.ts";
import { readonly_field_on_path, reject_swapped_field } from "./utils/readonly_path.ts";
import lint_regex_pattern from "./utils/regex_pattern_lint.ts";
import {
	enforce_not_iterated,
	enforce_place_not_frozen,
	enforce_root_not_frozen,
} from "./utils/spawn_region.ts";
import { place_name } from "./utils/split_swaps.ts";
import { maybe_mark_borrow_to_string_arg } from "./utils/string_mutation_scan.ts";
import synthesize_lambda_name from "./utils/synthesize_lambda_name.ts";
import {
	borrows_coalesce,
	reject_borrowed_coalesce,
	reject_borrowed_string_move,
} from "./utils/take_owned.ts";
import { is_self_synchronised } from "./utils/task_lends.ts";
import { is_value_struct_conformer } from "./utils/trait_slot.ts";
import { is_stand_in } from "./utils/type_bounds.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import type_name from "./utils/type_name.ts";
import { check_zero_result } from "./utils/unset_values.ts";
import value_facts, { field_facts, rename_path_bounds } from "./utils/value_facts.ts";
import value_from_value_node from "./utils/value_from_value_node.ts";
import {
	can_borrow_view_struct,
	reject_stale_views,
	struct_has_view_fields,
} from "./utils/view_fields.ts";

/**
 * Whether a call sits inside System-library code. Library internals maintain
 * length<=cap invariants and use computed indices that flow analysis can't
 * always prove, so unverifiable Buffer constraints are silently allowed
 * there (trusted to maintain their own invariants). Monomorphized clones
 * keep the flag (clone_node copies `is_library`), so core monos
 * (`Buffer_int`'s methods) are trusted through it too. Deliberately NOT
 * keyed on the enclosing struct's NAME: a name match (prefix `Buffer_…` /
 * `BigInt_…`, or an exact shadow) let user structs opt into the trusted
 * treatment by naming alone, shipping unverified runtime indices as
 * unchecked loads/stores.
 */
export function is_inside_core_method(status: CheckStatus): boolean {
	for (let i = status.stack.length - 1; i >= 0; i--) {
		const node = status.stack[i];
		if (node.node_type === "func") {
			return !!(node as FunctionNode).is_library;
		}
	}
	return false;
}

/**
 * Whether `type` is a heap `Array<T>`. `Array<T>` is parse-rewritten to
 * `{name: T, storage_kind: "heap_array"}` — the storage discriminant
 * distinguishes it deterministically from a raw `T[]`/`T[N]` stack array and
 * from an array-literal VALUE (both `storage_kind: "stack_array"`). A
 * length-bearing type is a stack array, not a heap Array. Used to (a) avoid
 * stamping a caller's literal length onto a dynamic `Array<T>` param, and
 * (b) decide whether a hoisted array-literal/range/stack-var arg must be
 * materialised as a heap array.
 */
function is_heap_array_type(type: Type | undefined): boolean {
	return type?.storage_kind === "heap_array";
}

/**
 * Whether a value struct has a `string` field (or a nested mv value struct
 * with one) — the "mv element" case for containers. Mirrors the build's
 * `struct_needs_auto_destroy` / `has_string_fields` (owning_buffer_specialize).
 */
function struct_has_string_fields(node: StructNode, status: CheckStatus): boolean {
	for (const field of node.fields) {
		if (field.type.is_ref) continue;
		if (field.type.name === "string" && !field.type.is_array) return true;
		const field_struct = field.type.name
			? structs_named(status.structs, field.type.name).find(
					(s) => !s.is_simple_type && !s.is_generic,
				)
			: undefined;
		if (field_struct && !field_struct.is_class && struct_has_string_fields(field_struct, status))
			return true;
	}
	return false;
}

/**
 * Whether a call argument is a stack-array VARIABLE (a value reference whose
 * type carries a compile-time `length`) bound to a heap `Array<T>` param. Such
 * args are copied into a heap `Array_<T>` temp at the call site — the param
 * promotes to `struct Array_<T>*`, so passing the stack array directly would
 * misalign `.length`/`.at`/iteration. Three shapes are excluded (the first two
 * rejected with a dedicated diagnostic, the third — mv value structs —
 * also rejected; see the heap-array param checks in check_function_call):
 * `ref` params (mutation must propagate to the caller's variable, which a
 * copy can't do), class-element arrays (the copy would share the instances —
 * double-free), and mv value-struct elements (string fields — the copy
 * would share the strings; List<T> deep-copies those soundly instead).
 */
function is_heap_array_var_copy(
	param: BaseNode,
	func_param: ParameterNode | undefined,
	param_type: Type,
	status: CheckStatus,
): boolean {
	if (param.node_type !== "value") return false;
	if (!is_heap_array_type(func_param?.type)) return false;
	// A heap `Array<T>` arg (is_array_heap) is already a `struct Array_<T>*`
	// and is forwarded directly — only a raw stack-array var (plain `is_array`
	// with a compile-time `length`) needs a copy.
	if (!param_type.is_array || !param_type.length || param_type.is_array_heap) return false;
	const elem_struct = structs_named(status.structs, param_type.name).at(0);
	if (elem_struct?.is_class) return false;
	if (elem_struct && !elem_struct.is_simple_type && struct_has_string_fields(elem_struct, status))
		return false;
	const name = (param as ValueNode).value;
	// A bare literal / null cannot be a stack-array variable; a value node
	// with an array type and a compile-time length is a stack-array local or
	// a `const` array global reference.
	return (
		name !== "null" && !/^[+-]?\d+$/.test(name) && !name.startsWith('"') && !name.startsWith("'")
	);
}

/**
 * Whether `node` — or the `access` node wrapping it — is one of a statement
 * list's statements. The checker stack's top at a method call is the
 * access_func itself; the statement list owning it sits below the
 * intermediate expression frames. The in-place push emission is a
 * multi-statement splice — it must only engage for a bare statement-position
 * call, never for a call nested in a larger expression (`let f()`, a
 * condition, an argument).
 */
function in_statement_position(node: BaseNode, status: CheckStatus): boolean {
	for (let s = status.stack.length - 1; s >= 0; s--) {
		const frame = status.stack[s] as { statements?: BaseNode[] };
		if (!frame || !Array.isArray(frame.statements)) continue;
		return frame.statements.some(
			(st) => st === node || (st.node_type === "access" && (st as AccessNode).access === node),
		);
	}
	return false;
}

/**
 * The statement immediately before `node` in the statement list that hosts
 * it (the in-place donor form's adjacency requirement), or undefined.
 */
function preceding_statement(node: BaseNode, status: CheckStatus): BaseNode | undefined {
	for (let s = status.stack.length - 1; s >= 0; s--) {
		const frame = status.stack[s] as { statements?: BaseNode[] };
		if (!frame || !Array.isArray(frame.statements)) continue;
		const idx = frame.statements.findIndex(
			(st) => st === node || (st.node_type === "access" && (st as AccessNode).access === node),
		);
		return idx > 0 ? frame.statements[idx - 1] : undefined;
	}
	return undefined;
}

/** The nearest enclosing function node on the checking stack. */
function enclosing_function_node(status: CheckStatus): BaseNode | undefined {
	for (let s = status.stack.length - 1; s >= 0; s--) {
		if (status.stack[s].node_type === "func") return status.stack[s];
	}
	return undefined;
}

/** Whether `name` is a `ref` binding. Its slot holds a POINTER (the backends
 *  deref it on every use), so the slot's address isn't the receiver's. */
function binds_ref(name: string, status: CheckStatus): boolean {
	const value = status.values.findLast((v) => v.name === name);
	return !!(value?.type?.is_ref || value?.is_ref_binding);
}

/**
 * The in-place lowering's receiver gate. A BARE LOCAL's name, or — the
 * field-path tranche — a `root.<field>...` chain of field hops ending at
 * the container, where the root is the method receiver (`self`) or a
 * non-param local, and every hop's field type is a materialized struct
 * the addressing can spell (an inline value struct, or a class instance —
 * including a `Box<T>` field post-rewrite). Both spellings re-derive the
 * receiver's address after any call (a frame slot or register-held
 * receiver plus per-hop addressing), which is exact because nothing the
 * splice runs can rebind the root: a callee cannot see a method's `self`
 * or a caller's local (functions don't close over them; lambdas and
 * `ref`-argument callees are rejected by in_place_arg_tree_ok /
 * in_place_call_ok), so the container can't move between the slot capture
 * and the length bump.
 */
function in_place_receiver_ok(
	self_value: string | undefined,
	self_path: string | undefined,
	self_target: BaseNode | undefined,
	status: CheckStatus,
	allow_field_path: boolean,
): boolean {
	if (!self_value) return false;
	if (self_path === self_value) {
		// A bare local receiver: reserve and the slot math address it by
		// name in both backends (a param's spelling differs).
		const vi = status.values.findIndex((v) => v.name === self_value && !v.is_param);
		return vi >= status.function_value_base && !binds_ref(self_value, status);
	}
	if (!allow_field_path) return false;
	// `root.<field>...`: the root is the method receiver or a non-param
	// local (globals sit below `function_value_base` — a callee could
	// reassign a global's field, stranding the captured slot). Every
	// intermediate hop reads its stamped access type, monomorphized: a
	// generic template hop is an unmaterialized layout, and a nullable
	// non-class hop has no pointer slot to load — the addressing is only
	// defined for the rest. A `Box<T>` field hop arrives post-rewrite
	// (the checker's transparent access spells `__value`): the wrapper
	// mono is a class (pointer hop), `__value` itself is inline in the
	// pointee. The final hop's type is the container itself, gated by the
	// container contract clauses at the call sites.
	const path = in_place_receiver_path(self_target);
	if (!path || path.fields.length === 0) return false;
	if (path.root !== "self") {
		const vi = status.values.findIndex((v) => v.name === path.root && !v.is_param);
		if (!(vi >= status.function_value_base)) return false;
		if (binds_ref(path.root, status)) return false;
	}
	for (let i = 0; i < path.nodes.length - 1; i++) {
		const hop_type = path.nodes[i].access.type;
		if (!hop_type?.name || hop_type.is_view || hop_type.is_ref || hop_type.is_array) {
			return false;
		}
		const hop_mono = mono_type_name(hop_type);
		const hop_struct = structs_named(status.structs, hop_mono).at(0);
		if (!hop_struct || hop_struct.is_simple_type || hop_struct.is_generic) return false;
		if (hop_type.is_nullable && !hop_struct.is_class) return false;
	}
	return true;
}

/**
 * Walk the checking stack to find the nearest enclosing FunctionNode and check
 * whether its scope is a method of a core data structure.
 */
export default function check_function_call(
	node: FunctionCallNode | AccessFunctionCallNode,
	status: CheckStatus,
	func: FunctionNode,
	target_type?: Type,
	self_value?: string,
	self_path?: string,
	self_target?: BaseNode,
): boolean {
	// Stamp the resolved callee so build-time passes can consult the exact
	// FunctionNode (overloads, monos) — used for the hidden string-length
	// companion params (`ParameterNode.hidden_len`). Non-enumerable by
	// design (see set_resolved_function).
	// Named arguments (`f(1, timeout = 500)`) move into parameter order
	// before anything reads the arguments by position.
	if (!bind_named_args(node, func, status)) return false;
	set_resolved_function(node, func);
	// Read before the checks below move arguments to temporaries.
	const places = node.params.map(place_of);
	const written = node.params.slice();
	for (const given of [self_target, ...written]) reject_stale_views(given, status);
	// A `ref out T` callee lends its result: the one signal every backend's
	// ownership classification reads (never the method's name or body).
	if (func.returns_borrow) node.borrow_return = true;
	lint_regex_entry_pattern(node, func, status);
	lint_deprecated_call(node, func, status);
	// A nullable or array type argument's instantiation binds `T` to a wrapper
	// struct: wrap the arguments that feed one (generic_arg_wrap.ts).
	wrap_generic_call_args(node, func);

	// A library call that hands back a fresh array of the elements it reads
	// copies them: `Array.copy()`, `+` / `*` (`add` / `mul`) deep-copy
	// strings, nested rows, and struct elements through their own `copy()`.
	// Any other element that owns heap memory (a class, a struct without a
	// `copy()`) would be shared between the arrays and freed twice. The
	// signature says so — a plain `out` array of the receiver's own element
	// type — not the method's name.
	const fresh_array =
		!!func.is_library &&
		(!!func.return_type?.is_array || func.return_type?.storage_kind === "heap_array") &&
		!func.return_type.is_ref &&
		!func.return_type.is_view;
	if (
		fresh_array &&
		node.node_type === "access_func" &&
		target_type?.is_array &&
		func.return_type!.name === target_type.name &&
		!!func.return_type!.elem === !!target_type.elem &&
		!array_elements_copyable(target_type, status)
	) {
		add_error(
			status,
			"copy_shares_elements",
			`${func.name}() would share the elements' heap memory --> ${func.name}() supports plain values, strings, arrays, and structs with a copy()`,
			node.start,
		);
	}
	// A static one that fills a fresh array from an argument of its element
	// type (`Array.with(v, n)`) copies that seed into every slot, so the
	// element needs the same copy story.
	if (
		fresh_array &&
		!func.params.some((p) => p.is_self_param) &&
		func.params.some((p) => !p.type.is_array && p.type.name === func.return_type!.name) &&
		!array_elements_copyable(func.return_type!, status)
	) {
		add_error(
			status,
			"array_fill_shares_seed",
			`Array.${func.name}() would share the seed's heap memory between slots --> give '${func.return_type!.name}' a copy(), or fill the slots with set()`,
			node.start,
		);
	}

	// Scope gate (docs/SCOPING.md): the calling file must reach the callee's
	// namespace — its own, an ancestor (parent namespaces are accessible), or
	// an import. `internal` functions resolve only from inside the declaring
	// package; unmarked functions only from the namespace and its descendants.
	// Trusted (`allow_internal`) builds keep pre-scoping access to library
	// internals.
	// A monomorphized body's METHOD calls go through the substituted type
	// (gated at the instantiation site — the generated body is compiler
	// glue), as do its constructions (`T()`, or a synthesized default);
	// its other free-function calls name the same callee in every
	// specialization, so they are gated like any other body's.
	// (An enum's method is a function by now, but it was called through its type.)
	const free_call =
		node.node_type === "func_call" && !target_type && func.name !== "#init" && !func.enum_method_of;
	if (
		!status.allow_internal &&
		!(node as { synthesized_access?: boolean }).synthesized_access &&
		(!status.is_mono_body_recheck || free_call)
	) {
		const ctx = accessor_context(status);
		if (ctx) {
			const { ns: accessor_ns, imports, roots } = ctx;
			// Returns whether resolution may continue. A `pub` callee only
			// lacks its import: reported once per file, then the call keeps
			// resolving so later uses don't cascade.
			const report = (vis: "pub" | "private" | "internal", decl_ns: string, name: string) => {
				if (vis === "pub") {
					report_not_imported(status, ctx, decl_ns, name, node.start);
					return true;
				}
				const key = `${name}@${accessor_ns}`;
				if (!status.reported_scope_errors?.has(key)) {
					status.reported_scope_errors?.add(key);
					add_error(
						status,
						"cannot_access_function",
						`Can't access ${vis} function: ${name}`,
						node.start,
					);
				}
				return false;
			};
			if (func.name === "#init") {
				// Constructing a struct checks the STRUCT's visibility: `Foo()`
				// names the type as much as the constructor.
				const struct_name = target_type?.name || func.return_type.name;
				const struct = structs_named(status.structs, struct_name).at(0);
				const struct_ns = struct ? decl_namespace(struct) : undefined;
				const struct_vis = (struct?.visibility ?? "pub") as "pub" | "private" | "internal";
				if (
					struct &&
					struct_ns !== undefined &&
					!is_visible(struct_ns, struct_vis, accessor_ns, imports, roots) &&
					!status.reported_scope_errors?.has(`${struct_name}@${accessor_ns}`)
				) {
					if (
						!report(
							struct_vis,
							struct_ns,
							struct_vis === "pub" ? user_type_name(struct_name, status) : node.name,
						)
					)
						return false;
				}
			} else {
				const func_ns = decl_namespace(func);
				const func_vis = (func.visibility ?? "pub") as "pub" | "private" | "internal";
				// Built-in scalar methods (int/string's to_string, the string
				// operators, ...) are language surface — string interpolation
				// desugars to `to_string` calls — never namespace-gated. The
				// receiver is the owner when the callee's own scope is not yet
				// assigned.
				const receiver_builtin = !!target_type && built_in_types.includes(target_type.name);
				if (
					func_ns !== undefined &&
					!decl_is_builtin_scoped(func) &&
					!receiver_builtin &&
					!is_visible(func_ns, func_vis, accessor_ns, imports, roots)
				) {
					const owner = (func.scope as { name?: string } | undefined)?.name ?? target_type?.name;
					const shown =
						owner && func_vis === "pub"
							? `${user_type_name(owner, status)}.${node.name}`
							: node.name;
					if (!report(func_vis, func_ns, shown)) return false;
				}
			}
		}
	}

	node.type = func.return_type;
	node.is_static = func.is_static;

	// A method on a GENERIC receiver: rebind the callee's return-type params
	// (`Buffer<T>.copy -> out Buffer<T>`) through the receiver's concrete
	// type args (`keys: Buffer<TK>` -> `Buffer<TK>`). Without this the
	// callee's OWN param name (`T`) leaks into the caller's context — the
	// generic-instantiation flow below then fails to recognize it as an
	// unresolved param of THIS body (a `T` inside a `TK`-param body) and
	// materializes a phantom `Buffer_T` mono.
	if (target_type?.type_args?.length && node.type?.type_args?.length) {
		const owner = func.scope as import("../nodes/StructNode.ts").default | undefined;
		if (
			owner &&
			owner.node_type === "struct" &&
			owner.is_generic &&
			owner.type_params.length === target_type.type_args.length
		) {
			const rebind = new Map<string, string>();
			owner.type_params.forEach((tp, i) =>
				rebind.set(tp, wrap_type_arg(owner.name, target_type.type_args![i], status).name),
			);
			node.type = substitute_type(node.type, rebind);
		}
	}

	// Flow a generic return type's monomorphized instantiation at
	// call-resolution time. A cross-file callee checked later in the merge
	// order still carries its bare return annotation (`out List<Diff>`) here:
	// the root gather's instantiate_generic_type ran in a single
	// statement-order pass, before the generic's own struct was registered.
	// Materializing the mono now lets every consumer of this call's type
	// (the LHS binding, member access, the build) see the concrete
	// instantiation regardless of merge order. No-op for non-generic types,
	// already-materialized monos (monomorphize reuses them), and unresolved
	// type params inside generic bodies (deferred to monomorphization).
	if (node.type?.type_args?.length) {
		instantiate_generic_type(node.type, status);
	}

	// Deep-const: a method dispatched on a const receiver yields a read-only
	// (`is_const_ref`) class reference. The flag propagates through all
	// downstream uses — field writes, ref/mv forwarding, and mutating
	// (`ref self`) dispatch are rejected at their respective check sites.
	// Only applies when the return type is a class (value types are returned
	// by copy and need no const-ification). See FOLLOWUP.md "Deep-const".
	if (
		node.type &&
		node.type.name &&
		self_value && // method call (not a free function)
		is_class_type(node.type.name, status) &&
		receiver_is_const(target_type, self_value, status)
	) {
		node.type = clone_type(node.type);
		node.type.is_const_ref = true;
	}

	// A null-preserving `.copy()` on a `string?` receiver yields `string?`
	// (null in → null out — both backends lower the call with a null guard
	// that produces a zero pair for a null receiver). The signature's return
	// type is cloned so the shared `string.copy` return type is never
	// mutated for subsequent non-nullable call sites.
	if (
		func.name === "copy" &&
		func.params.some((p) => p.is_self_param) &&
		target_type?.name === "string" &&
		target_type.is_nullable &&
		!target_type.is_view &&
		!target_type.is_array &&
		node.type?.name === "string" &&
		!node.type.is_nullable
	) {
		node.type = clone_type(node.type);
		node.type.is_nullable = true;
	}

	const variadic_param_index = func.params.findIndex((p) => p.is_variadic);
	const self_offset = func.params[0]?.is_self_param ? 1 : 0;

	let required_param_count = 0;
	for (const param of func.params) {
		if (param.is_variadic) continue;
		if (!param.default_value) {
			required_param_count++;
		}
	}
	if (func.params[0]?.is_self_param) {
		required_param_count -= 1;
	}

	// Count non-variadic params EXCLUDING self: the call site doesn't pass
	// self, so its arg list aligns with func params minus the self slot.
	const non_variadic_param_count = func.params.filter(
		(p) => !p.is_variadic && !p.is_self_param,
	).length;
	const variadic_arg_count =
		variadic_param_index >= 0 ? node.params.length - non_variadic_param_count : 0;

	if (variadic_param_index >= 0 && variadic_arg_count < 0) {
		add_error(
			status,
			"missing_arguments",
			`Parameters missing for function: ${node.name}`,
			node.start,
		);
		return false;
	} else if (variadic_param_index < 0 && node.params.length > func.params.length - self_offset) {
		add_error(
			status,
			"too_many_arguments",
			`Too many parameters for function: ${node.name}`,
			node.start,
		);
		return false;
	} else if (node.params.length < required_param_count) {
		add_error(
			status,
			"missing_arguments",
			`Parameters missing for function: ${node.name}`,
			node.start,
		);
		return false;
	}

	if (variadic_param_index >= 0) {
		const variadic_elem_type = func.params[variadic_param_index].type;
		// Variadic args begin at variadic_param_index - self_offset in the
		// call's param list (self is implicit, not passed by the caller).
		const variadic_start = variadic_param_index - self_offset;
		const variadic_args = node.params.splice(variadic_start, variadic_arg_count);
		// The parser records `mv x` by argument POSITION; packing folds the
		// variadic arguments into one array, so carry each move onto its
		// element (the array literal's ownership rule reads it there) and
		// renumber: the packed array takes the first variadic slot, and
		// passes with `mv` when any element did (an `mv ...` parameter).
		const moves = node.move_param_indices;
		if (moves?.length) {
			let any_moved = false;
			for (let k = 0; k < variadic_args.length; k++) {
				if (!moves.includes(variadic_start + k)) continue;
				any_moved = true;
				const arg = variadic_args[k];
				if (arg.node_type === "value") (arg as ValueNode).is_moved = true;
			}
			const kept = moves.filter(
				(m) => m < variadic_start || m >= variadic_start + variadic_arg_count,
			);
			if (any_moved) kept.push(variadic_start);
			node.move_param_indices = kept.map((m) =>
				m >= variadic_start + variadic_arg_count ? m - variadic_arg_count + 1 : m,
			);
		}
		const array_node = new ArrayValuesNode(variadic_args[0]?.start ?? 0, variadic_args);
		array_node.type = new Type(variadic_elem_type.name);
		array_node.type.type_args = variadic_elem_type.type_args;
		array_node.type.is_array = true;
		array_node.borrows_elements = !func.params[variadic_param_index].is_moved;
		node.params.splice(variadic_start, 0, array_node);
		node.variadic_param_name = func.params[variadic_param_index].name;
		(node as FunctionCallNode).variadic_param_index = variadic_start;
	}

	// Fill in defaults for trailing params the caller omitted. The call's
	// arg list (`node.params`) aligns with `func.params` MINUS the implicit
	// `self` slot, so both the bound and the index must skip `self` — otherwise
	// a method call that omits a defaulted param pushes one default too many
	// and the later per-arg pass indexes past the end of `func.params`.
	const non_self_param_count = func.params.length - self_offset;
	while (node.params.length < non_self_param_count) {
		const missing_param = func.params[node.params.length + self_offset];
		if (missing_param?.default_value) {
			node.params.push(missing_param.default_value);
		} else {
			break;
		}
	}

	status.stack.push(node);

	// Collect argument values for constraint evaluation (all params, not just current)
	// Collect argument values for constraint evaluation
	// (all params, since constraints can reference other params like source.length)
	const constraint_args: StackValue[] = [];
	const constraint_nodes = new Map<string, BaseNode>();
	const receiver: ConstraintReceiver = {
		id: self_path ?? self_value,
		type: target_type || func.params[0]?.type,
		start: node.start,
	};
	const has_constraint = func.params.some((p) => p.constraint);
	const given: GivenArgument[] = [];
	const proven: ProvenConstraint[] = [];
	const check_constraint = (param: ParameterNode, constraint: BaseNode, arg?: BaseNode): void => {
		if (is_checked_operand(node)) return;
		const holds = check_argument_constraint(
			param,
			constraint,
			arg,
			constraint_args,
			constraint_nodes,
			receiver,
			status,
		);
		if (holds) proven.push({ param, constraint, arg });
	};
	if (self_offset && func.params[0].constraint) {
		check_constraint(func.params[0], func.params[0].constraint);
	}

	// Writer-form interpolation kinds (see interp_arg_kinds.ts): collected
	// per argument as the loop unwraps numeric `.to_string()` wraps; the
	// node's name gains the suffix after the loop when any numeric kind
	// was recorded.
	const interp_kinds: string[] = [];

	// Named arguments are checked, and so run, in the order written; the
	// trailing defaults come last.
	const arg_order = [...(node.written_order ?? [])];
	for (let i = 0; i < node.params.length; i++) {
		if (!arg_order.includes(i)) arg_order.push(i);
	}
	for (const [position, i] of arg_order.entries()) {
		let param = node.params[i];
		const func_param = func.params[i + self_offset];

		// Record which arguments correspond to a nullable struct value
		// parameter (`T? p`, T a non-class struct) or a nullable scalar
		// parameter (`bool?`/`int?`/…). The build backends use this to emit
		// a companion `_has` flag alongside the value (see ROADBLOCKS
		// "Nullable structs"). Self-params (`ref self` / bare `self`) are
		// skipped — the receiver is never a nullable value.
		if (
			func_param &&
			func_param.type.is_nullable &&
			!func_param.is_self_param &&
			!func_param.type.is_ref &&
			!func_param.type.is_array
		) {
			const s = structs_named(status.structs, func_param.type.name).find(
				(st) => !st.is_class && !st.is_simple_type,
			);
			if (s || is_nullable_scalar_type(func_param.type, status)) {
				if (!node.nullable_param_indices) node.nullable_param_indices = [];
				if (!node.nullable_param_indices.includes(i)) {
					node.nullable_param_indices.push(i);
				}
			}
		}

		// Record which arguments correspond to a `view T` parameter (notably
		// `view string`). The build passes a view as a (ptr, len) pair across
		// the call boundary: a view-typed argument passes through, while an
		// owned `string` argument is wrapped with its strlen (an implicit
		// owned→view borrow conversion — the caller keeps ownership).
		if (func_param && func_param.type.is_view && !func_param.is_self_param) {
			if (!node.view_param_indices) node.view_param_indices = [];
			if (!node.view_param_indices.includes(i)) {
				node.view_param_indices.push(i);
			}
		}

		// Set expected_type to the function parameter's type so that
		// untyped values (e.g. array literals) are inferred correctly,
		// rather than leaking the outer declaration's expected_type.
		// A lambda argument to a func-typed parameter infers its parameter
		// and return types from the parameter's signature — the same merge a
		// func-typed declaration/assignment does. Without it the lambda's
		// params are untyped ("Unknown value: x"). Covers both a func-typed
		// parameter and a func-typed struct FIELD's ctor param (both carry
		// func_params/func_return_type).
		//
		// An anonymous lambda has no name to emit under; both backends lower
		// a lambda value to a file-scope function, so synthesize a unique
		// emission name first (named functions keep theirs).
		if (func_param?.func_params) {
			param = node.params[i] = wrap_func_argument(
				param,
				func_param.func_params,
				func_param.func_return_type,
				status,
			);
		}
		if (param.node_type === "func" && !(param as FunctionNode).name) {
			synthesize_lambda_name(param as FunctionNode, status);
		}
		if (param.node_type === "func" && func_param?.func_params?.length) {
			const rhs_func = param as FunctionNode;
			take_lambda_param_types(rhs_func, func_param.func_params, status);
			if (func_param.func_return_type && !rhs_func.return_type.name) {
				rhs_func.return_type = func_param.func_return_type;
				check_merged_missing_return(rhs_func, status);
			}
		}

		const old_expected_type = status.expected_type;
		// Permit passing a nullable var — or the `null` literal — when the
		// parameter itself is nullable. Mirrors the save/restore pattern used
		// in check_operation_node for == / != / ??.
		const old_allow_null = status.allow_null_value;
		const old_variadic_arg = status.checking_variadic_arg;
		// A function whose own check comes later (a library method, one declared
		// further down) still has its variadic tuple as written; give it the
		// type check_function_parameter_node will.
		if (
			func_param?.is_variadic &&
			func_param.type.name === "tuple" &&
			!func.type_params?.length &&
			!status.structs.some((s) => s.is_generic && s.functions.includes(func))
		) {
			func_param.type = materialize_type(func_param.type, status);
			func_param.type.is_array = true;
			func_param.is_variadic_tuple = true;
		}
		if (func_param) {
			status.expected_type = func_param.type;
			if (func_param.type.is_nullable || func_param.type.is_nullable_array) {
				status.allow_null_value = true;
			}
			// A variadic-tuple parameter (`...[TK, TV] pairs`): the argument
			// array is packed by the variadic machinery, whose seeding records
			// make owning elements sound. Marked so array-of-tuples gates
			// stand down (Map(["a", 1]) is an established-sound shape).
			if (func_param.is_variadic) {
				status.checking_variadic_arg = true;
			}
		}

		const hoisted_before_param = status.allocations.length;
		// What is known of the scalars passed so far has to survive this one.
		const kept = given.filter((g) => g.is_copy).map((g) => constraint_args[g.at]);
		status.values.push(...kept);
		const is_valid = check_node(param, status);
		for (const entry of kept) {
			const index = status.values.lastIndexOf(entry);
			if (index >= 0) status.values.splice(index, 1);
		}
		if (!is_valid) {
			status.expected_type = old_expected_type;
			status.allow_null_value = old_allow_null;
			status.checking_variadic_arg = old_variadic_arg;
			continue;
		}
		status.expected_type = old_expected_type;
		status.allow_null_value = old_allow_null;
		status.checking_variadic_arg = old_variadic_arg;
		if (func_param?.is_variadic && param.node_type === "array") {
			hoist_variadic_values(param as ArrayValuesNode, func_param.is_moved, status);
		}
		// This argument runs before the callee does, so whatever was proved about
		// the ones before it must still hold (`at(xs, 0, drop(ref xs))`).
		if (has_constraint && (status.allocations.length > hoisted_before_param || calls(param))) {
			for (const g of given) {
				const { name } = constraint_args[g.at];
				if (!g.is_copy) {
					constraint_args[g.at] = value_facts(g.arg, g.type, name, status);
				} else if (writes_place(param, g.arg, status)) {
					// The variable isn't what was passed any more.
					constraint_nodes.delete(name);
				}
			}
			// The callee gets the receiver as it was, not as this argument left it.
			if (self_target && can_save(receiver.type) && writes_place(param, self_target, status)) {
				receiver.id = SAVED_RECEIVER;
			}
			for (const p of proven.splice(0)) check_constraint(p.param, p.constraint, p.arg);
		}

		// Format specs (`\{expr:spec}`): validate the spec against the
		// argument's checked type and rewrite the argument into its
		// `Format.*` rendering call. Runs BEFORE the writer-form rewrite —
		// the replacement is an ordinary call-produced string, so the
		// classification below (and the all-string helper) is untouched.
		// Index 0 is the pattern literal — never spec'd.
		const spec =
			i > 0 && is_interp_name(node.name) && node.node_type === "func_call"
				? (node as FunctionCallNode).format_specs?.[i - 1]
				: undefined;
		if (spec) {
			const lowered = check_format_spec_arg(param, spec, status);
			if (lowered) {
				node.params[i] = lowered;
				param = lowered;
				// The synthesized `Format.*` call is NEW AST — check it here so
				// its type stamps (and the arg stamps the outer call needs:
				// view/borrow marking on the `.to_string()` wrap passed to
				// `Format.pad`) are in place before the kinds pass below.
				check_node(lowered, status);
			}
		}

		// Writer-form interpolation (PERF_PLAN items 10/8 remainder): an
		// interpolation argument the parse layer wrapped in `.to_string()`
		// whose expression is a NUMERIC scalar drops the wrap — the argument
		// passes raw (the mixed helper renders it into its own buffer), so
		// the per-argument `to_string` malloc disappears. The wrap was
		// already checked (its target chain ran above, types stamped), so
		// unwrapping to the target is check-neutral; the node's name gains
		// the kinds suffix after the loop below. All-string arguments (and
		// already-`.to_string()`-spelled sources over strings) keep the
		// unsuffixed lowering untouched. Index 0 is the pattern literal —
		// never rewritten.
		if (i > 0 && is_interp_name(node.name) && parse_interp_name(node.name).kinds === null) {
			const rewrite = interp_arg_rewrite(param, status);
			if (rewrite.kind && rewrite.target) {
				node.params[i] = rewrite.target;
				param = rewrite.target;
				interp_kinds.push(rewrite.kind);
			} else {
				interp_kinds.push("s");
			}
		}

		// A capturing closure is a heap env + descriptor. A func-typed FIELD
		// of a VALUE struct cannot own it: value structs are copyable, so the
		// copies would share (and double-free) the descriptor, and the
		// non-mv func-field contract leaves it un-destroyed. Reject at the
		// constructor (CLOSURE.md Phase 2c). Class func fields own it via
		// `<Class>_destroy`.
		if (func_param && func.name === "#init" && value_owns_closure(param, status)) {
			const ctor_struct = structs_named(status.structs, node.name).at(0);
			// An OWNING struct is move-only — the descriptor moves with the
			// struct and is never shared — so a capturing closure in its func
			// field is sound. Only a COPYABLE value struct shares descriptors.
			if (ctor_struct && !ctor_struct.is_class && !ctor_struct.is_owning) {
				add_error(
					status,
					"capturing_closure_in_value_struct",
					`cannot store a capturing closure in a func field of value struct '${ctor_struct.name}' — value structs are copyable and would share the descriptor; use a class instead`,
					param.start,
				);
			}
		}

		// A `null` literal arg to a nullable struct VALUE parameter (`T? p`,
		// T a non-class struct) carries `Type("null")` from check_value_node,
		// which doesn't expose the param's struct name. The build backends
		// need that name to size the combined `[struct | flag]` storage they
		// materialise for a nullable-struct call site. Rewrite the arg's type
		// to the param's declared type so `get_struct_size` resolves
		// correctly. Narrow to non-class structs — nullable CLASS params
		// (`Box?`) have their own (pre-existing) call convention that doesn't
		// need this. A nullable `string` param is rewritten too: the fat
		// pair ABI needs the arg to carry the param's type so both backends
		// recognize it as a two-slot string arg (and lower the literal to
		// the zero pair instead of a bare 0).
		if (
			func_param &&
			func_param.type.is_nullable &&
			!func_param.type.is_ref &&
			!func_param.type.is_array &&
			!func_param.type.is_view &&
			param.node_type === "value" &&
			(param as ValueNode).value === "null"
		) {
			const s = func_param.type.name
				? structs_named(status.structs, func_param.type.name).find(
						(st) => !st.is_class && !st.is_simple_type,
					)
				: undefined;
			if (s || func_param.type.name === "string") {
				(param as ValueNode).type = func_param.type;
			}
		}

		const param_type = type_from_value_node(param, status);
		// A struct with `view` fields borrows from this frame's storage, so a
		// callee may only read it (can_borrow_view_struct). A `mv` or `ref`
		// parameter, a constructor or a container could keep it for longer.
		if (
			param_type &&
			!param_type.is_view &&
			!param_type.is_ref &&
			param_type.name &&
			!status.is_library_instance &&
			struct_has_view_fields(param_type.name, status) &&
			!can_borrow_view_struct(func, func_param, param_type)
		) {
			add_error(
				status,
				"cannot_pass_view_struct",
				`cannot pass a '${param_type.name}' here — structs with 'view' fields are scope-local, so a function can only read one, through a plain parameter; pass the fields (the views) instead`,
				param.start,
			);
		}
		const param_value = value_from_value_node(param);
		const has_ref_keyword = node.ref_param_indices?.includes(i) ?? false;
		// A `ref` argument hands the callee a mutable alias: any offset fact
		// referencing this variable (e.g. `j < n - d` from an enclosing loop
		// condition) is stale the moment the callee writes through the
		// reference — sweep it conservatively.
		// What the callee is given, before that is forgotten. (Unless a later
		// argument writes it first.)
		const passed =
			has_ref_keyword &&
			func_param?.constraint &&
			!node.params.some((arg, k) => k !== i && writes_place(arg, param, status))
				? value_facts(param, param_type, argument_name(func_param.name), status)
				: undefined;
		if (has_ref_keyword && param.node_type === "value") {
			invalidate_token_facts((param as ValueNode).value, status);
			// Its own value may be anything too. (A container's length facts
			// are left to the callee's declared effects.)
			forget_scalar_facts((param as ValueNode).value, status);
		}
		// A `ref` argument is the sanctioned callee-mutates shape: the callee
		// may pop/push/set (or rebind) the argument through the alias, so any
		// live ELEMENT borrow rooted at it (`ref r = xs.at(0)` before
		// `consume(ref xs)`) is stale afterwards — a pop's backward shift
		// reads the wrong slot, a growth realloc frees the slab. Mirror the
		// `ref self` receiver path (check_access_node): hoisted alias temps
		// revert to their owning copy, borrows rooted at the ultimate owner
		// (field-path arguments root at the base variable) are poisoned.
		// The StableIndexable keep-alive exemption does not apply here — the
		// callee's body is opaque at the call site, so the pass must assume
		// the full mutator family.
		if (has_ref_keyword) {
			const ref_owner = receiver_owner_of(param, status);
			if (status.hoisted_element_borrows?.has(param_value)) {
				revert_hoisted_element_borrows(status, "", param_value);
			} else if (ref_owner) {
				revert_hoisted_element_borrows(status, ref_owner);
			}
			if (ref_owner) {
				// A for-of body may not hand its iterated container out
				// mutably (`grow(ref xs)` inside `for x of xs`).
				enforce_not_iterated(ref_owner, status, param.start, root_and_path_of(param)?.path);
				// Only a method's receiver can declare what it replaces
				// (FIELD_EFFECTS.md), so every borrow from the argument ends.
				invalidate_borrows_of(status, ref_owner);
				// The callee may also WRITE a scalar ref argument (`ref int i`);
				// a place stamp naming it (`items[i]`) and its `!=` facts die.
				if (param_value) downgrade_place_stamps(param_value, status);
			}
			// Nor may it hand out what a task is using. (A spawned call's own
			// arguments are lent once it is resolved.)
			if (status.spawned_call !== node && !is_self_synchronised(param_type, status)) {
				enforce_place_not_frozen(param, status);
			}
			// Declared field effects rule 3: forwarding the current function's
			// clause-bound parameter (or a field path into it) must stay inside
			// the caller's declared set.
			if (func_param?.type.is_ref) {
				verify_field_effects_at_ref_arg(param, func_param, func, status, param.start);
			}
		}
		// OWNED value-struct parameter: the callee fully owns a normalized
		// copy of the argument (pass-by-value — see the build-side
		// materialization + param record seeding). Stamped when the callee
		// has a body (it frees the param's string fields at its scope exit),
		// the parameter is a concrete value struct with direct string
		// fields, and it is not the receiver / a ref / nullable / variadic
		// parameter (those keep their existing conventions).
		//
		// A `mv T` parameter of that same shape gets the TRANSFER row of
		// the ownership table instead: no boundary copy, the argument's
		// string ownership moves into the callee (whose seeded records free
		// it) — stamped as move_owned_param_indices so the builds drop the
		// donor's records rather than freeing them.
		if (
			func &&
			func_param &&
			func.has_body &&
			// Free functions only: methods of structs (and mono container
			// clones) receive elements/slots by address for in-place access
			// (Buffer.modify, Map internals) — seeding them as owned would
			// free the container's storage at the method's exit. The
			// self-param check is structural: monomorphized method clones can
			// have an unset `scope` back-pointer, but they always carry the
			// cloned `self`.
			(!func.scope || func.scope.node_type !== "struct") &&
			!func.params.some((p) => p.is_self_param) &&
			// Functions whose address escapes into a func-typed value are
			// invoked through pointers with BORROWED arguments — no
			// pass-by-value.
			!func.address_escaped &&
			!func_param.is_self_param &&
			!func_param.is_variadic &&
			!func_param.type.is_ref &&
			!func_param.type.is_nullable &&
			func_param.type.name &&
			!is_owning_struct_type_requiring_move(func_param.type, status)
		) {
			const owned_struct = structs_named(status.structs, func_param.type.name).find(
				(st) => !st.is_simple_type && !st.is_class,
			);
			if (
				owned_struct &&
				!(owned_struct.traits ?? []).length &&
				direct_string_fields(owned_struct).length > 0 &&
				!struct_needs_destroy(owned_struct, status)
			) {
				const transfer = func_param.is_moved;
				const indices = transfer
					? ((node as FunctionCallNode).move_owned_param_indices ??= [])
					: ((node as FunctionCallNode).owned_value_param_indices ??= []);
				if (!indices.includes(i)) {
					indices.push(i);
				}
			}
		}
		const has_mov_keyword = node.move_param_indices?.includes(i) ?? false;
		if (
			param.node_type === "value" &&
			status.static_array_candidates?.some((d) => d.name === (param as ValueNode).value) &&
			!has_mov_keyword &&
			!func_param.is_moved &&
			!func_param.type.is_ref &&
			!node.swap_params?.has(i) &&
			!node.ref_param_indices?.includes(i) &&
			func.name !== "#init"
		) {
			// Only borrowed: a static array literal stays valid (see
			// static_array_literals.ts).
			status.static_array_borrows?.add(param);
		}
		// A `view string` argument cannot cross into an owned `string`
		// parameter: the callee expects a heap-owned pair it may free or
		// return, and the backends diverge today (aarch64 silently aliases
		// the borrow; C fails to compile — `passing 'nomen_view' to
		// parameter of incompatible type 'nomen_string'`). Materialize at
		// the call site with `.to_string()`. (A `view string` PARAM — the
		// reverse direction — is the supported implicit owned→view borrow,
		// handled by view_param_indices below.) A container's lookup only
		// compares its key, so that may be a view.
		if (
			func_param &&
			func_param.type.name === "string" &&
			!func_param.type.is_view &&
			!func_param.type.is_array &&
			param_type.name === "string" &&
			param_type.is_view &&
			!is_lookup_key(func, func_param, status)
		) {
			add_error(
				status,
				"cannot_pass_view",
				`cannot pass a 'view string' to string parameter '${func_param.name}' — call .to_string() to materialize an owned copy`,
				param.start,
			);
		}
		if (func_param.type.is_ref && !has_ref_keyword) {
			add_error(
				status,
				"missing_ref_keyword",
				`Missing 'ref' keyword for ref parameter '${func_param.name}'`,
				param.start,
			);
		} else if (!func_param.type.is_ref && has_ref_keyword) {
			add_error(
				status,
				"unexpected_ref_keyword",
				`Unexpected 'ref' keyword for non-ref parameter '${func_param.name}'`,
				param.start,
			);
		}
		// A `ref` parameter receives a mutable borrow, so the argument must be
		// a mutable lvalue. A bare `const` variable is immutable and cannot be
		// borrowed mutably — passing one would let the callee silently mutate
		// the caller's supposedly-constant value. (`var` locals and existing
		// `ref`/borrow values are mutable; temporaries are non-`value` nodes
		// and are skipped here.)
		if (func_param.type.is_ref && has_ref_keyword && param.node_type === "value") {
			// The callee may mutate a `ref` argument, so the caller's binding is
			// not safely `const` — record it so the warning pass doesn't
			// recommend `const` for it.
			status.mutated_local_names?.add(param_value);
			const arg_decl = status.values.findLast((v) => v.name === param_value);
			if (arg_decl && arg_decl.declaration === "const" && !arg_decl.type.is_ref) {
				add_error(
					status,
					"cannot_pass_const_ref",
					`Cannot pass const '${param_value}' to ref parameter '${func_param.name}' — declare it 'var' or pass a mutable value`,
					param.start,
				);
			} else if (arg_decl?.ref_source) {
				// A `ref` alias is as read-only as what it was taken from.
				reject_read_only_change(param, status, param.start);
			}
		}
		// A container accessor (`ref xs.at(i)`, `ref buf.load(i)`) hands its
		// element back by value, so the callee would change a copy.
		if (func_param.type.is_ref && has_ref_keyword) {
			const found = container_accessor_call(param, status);
			if (found) {
				add_error(
					status,
					"cannot_pass_ref",
					`Cannot pass '.${found.call.name}(...)' to ref parameter '${func_param.name}': it returns a copy of the element; pass a 'var' holding it, then store it back with '.set(...)'`,
					param.start,
				);
			}
		}
		if (func_param.type.is_ref && has_ref_keyword && func_param.type.is_nullable) {
			stamp_null_wrapper(func_param, status);
			node.ref_nullable_args = node.ref_nullable_args?.filter((a) => a.index !== i);
			if (
				!func_param.type.is_array &&
				!place_holds_null(param, status) &&
				// (A null flag is passed whatever the body does.)
				(func_param.null_wrapper || may_store_param(func, func_param.name, status))
			) {
				add_error(
					status,
					"cannot_pass_ref",
					`Cannot pass '${place_name(param)}' to ref parameter '${func_param.name}': it can be set to null, so it needs to be declared nullable`,
					param.start,
				);
			}
			if (func_param.null_wrapper) {
				(node.ref_nullable_args ??= []).push({ index: i, param: func_param });
			}
		}
		// A `ref` argument lets the callee write the field, so a `const` field,
		// or a `readonly` one outside its declaring type, cannot be passed by
		// ref — the same rule as assigning it directly (check_assignment_node).
		// Without this, `set(ref buf.cap)` could store a negative capacity that
		// the verifier and the aarch64 bounds fold both assume can't exist.
		if (func_param.type.is_ref && has_ref_keyword && param.node_type === "access") {
			const access = param as AccessNode;
			if (access.access.node_type === "access_field") {
				const field_access = access.access as AccessFieldNode;
				const target_type = type_from_value_node(access.target, status);
				const struct = structs_named(status.structs, target_type.name).at(-1);
				const field = struct?.fields.find((f) => f.name === field_access.name);
				if (field?.declaration === "const" && !field.is_view_keyword) {
					add_error(
						status,
						"cannot_pass_const_field",
						`Cannot pass const field '${field_access.name}' to ref parameter '${func_param.name}'`,
						param.start,
					);
				}
			}
			// Part of a const local, a plain parameter or plain `self`.
			// (A const reference is reported below.)
			if (!param_type.is_const_ref) reject_read_only_change(param, status, param.start);
			// A readonly field anywhere on the path (`ref c.count`, or
			// `ref h.ro.inner`, which writes `ro`'s storage).
			const readonly_segment = readonly_field_on_path(param, status);
			if (readonly_segment) {
				add_error(
					status,
					"cannot_pass_readonly",
					`Cannot pass readonly field '${readonly_segment.field}' to ref parameter '${func_param.name}' from outside ${readonly_segment.struct_name}`,
					param.start,
				);
			}
		}
		// A `ref` argument must be a mutable LVALUE — a named variable or an
		// access chain rooted at one (`ref p.f`). Literals (`ref 5`) and
		// computed expressions (`ref a * 2`) have no caller storage to borrow:
		// both backends materialized an address for them anyway (aarch64
		// emitted `adr x0, 5`; C emitted `&(a * 2L)`, an rvalue address —
		// clang rejects it), producing builds that cannot compile or that
		// crash. Mutations to a hoisted temporary would also be silently
		// discarded, so the hoist path the non-ref computed args take is not
		// an option here.
		if (func_param.type.is_ref && has_ref_keyword) {
			const is_name_arg =
				param.node_type === "value" &&
				/^[A-Za-z_][A-Za-z0-9_]*$/.test(value_from_value_node(param));
			const is_access_arg = param.node_type === "access";
			if (!is_name_arg && !is_access_arg) {
				const kind = param.node_type === "value" ? "literal" : "computed";
				add_error(
					status,
					"cannot_pass_value",
					`Cannot pass a ${kind} value to ref parameter '${func_param.name}' — a mutable borrow requires a mutable value; assign it to a 'var' first`,
					param.start,
				);
			}
		}
		// Deep-const: a const_ref (read-only class reference extracted from a
		// const source) cannot be forwarded to a `ref` (mutable borrow) or
		// `mv` (ownership-transferring) parameter — either would let the
		// callee mutate the const object. This catches forwarded method-call
		// results (e.g. `f(const_list.at(0))`) that the bare-name check above
		// misses (it only fires for `param.node_type === "value"`). See
		// FOLLOWUP.md "Deep-const".
		// (Moving a match payload has its own error.)
		const moves_payload =
			!func_param.type.is_ref &&
			param.node_type === "value" &&
			!!status.values.findLast((v) => v.name === value_from_value_node(param))?.case_binding_of;
		if (
			param_type.is_const_ref &&
			(func_param.type.is_ref || func_param.is_moved) &&
			!moves_payload
		) {
			const kind = func_param.type.is_ref ? "ref" : "mv";
			add_error(
				status,
				"cannot_pass_const_reference",
				`Cannot pass a const reference to ${kind} parameter '${func_param.name}' — extract from a non-const source or use a plain (copy) parameter`,
				param.start,
			);
		}
		// A heap `Array<T>` param promotes to `struct Array_<T>*`, so a raw
		// stack-array argument (`T[]`/`T[N]`/literal-inferred var, or a
		// literal/range value) must be materialised into a heap copy at the
		// call site. Three shapes cannot be materialised soundly and are
		// rejected outright (previously they silently fell through to the raw
		// element-pointer codegen, which read/wrote the wrong memory):
		//   1. `ref Array<T>` params — the callee's `.set` mutations must
		//      propagate to the caller's variable, which a copy cannot do.
		//   2. class-element stack-array variables — the heap copy would
		//      share the instances with the caller's array (whose cleanup
		//      frees each element) — a double-free.
		//   3. mv value-struct elements (string fields) of a stack-array
		//      VARIABLE — the copy would share the caller's strings (List<T>'s
		//      Buffer deep-copies them). A literal's elements are fresh
		//      instances, so its heap materialisation owns them outright.
		if (
			func_param &&
			is_heap_array_type(func_param.type) &&
			param_type.is_array &&
			!param_type.is_array_heap
		) {
			const arg_is_stack_array_var =
				param.node_type === "value" && !param_type.is_view && !!param_type.length;
			const arg_is_literal = param.node_type === "array" || param.node_type === "range";
			const elem_struct = structs_named(status.structs, param_type.name).at(0);
			// The element as written (`string?` for a nullable-element slot).
			const elem_shown = type_name(param_type).replace(/^Array<(.*)>\??$/, "$1");
			if (func_param.type.is_ref && (arg_is_stack_array_var || arg_is_literal)) {
				add_error(
					status,
					"cannot_pass_stack_array_ref",
					`Cannot pass a stack array to 'ref Array<${elem_shown}>' parameter '${func_param.name}' — ` +
						`it would be materialised into a heap copy whose mutation cannot propagate back. ` +
						`Use a 'ref ${elem_shown}[]' parameter, or pass a heap 'Array<${elem_shown}>' variable`,
					param.start,
				);
			} else if (
				!func_param.type.is_ref &&
				arg_is_stack_array_var &&
				elem_struct &&
				(elem_struct.is_class || !!(elem_struct as { is_owning?: boolean }).is_owning)
			) {
				add_error(
					status,
					"cannot_pass_stack_array_mv",
					`Cannot pass a stack array of mv '${elem_shown}' instances to 'Array<${elem_shown}>' parameter '${func_param.name}' — ` +
						`the materialised heap copy would share the instances with the caller's array (double free). ` +
						`Build the heap array from fresh instances: pass an array literal, or use 'var Array<${elem_shown}>'`,
					param.start,
				);
			} else if (
				!func_param.type.is_ref &&
				arg_is_stack_array_var &&
				elem_struct &&
				!elem_struct.is_simple_type &&
				!elem_struct.is_class &&
				struct_has_string_fields(elem_struct, status)
			) {
				add_error(
					status,
					"cannot_pass_array",
					`Cannot pass an array of mv value struct '${elem_shown}' (string fields) to 'Array<${elem_shown}>' parameter '${func_param.name}' — ` +
						`the materialised heap copy would share the element strings. ` +
						`Use 'List<${elem_shown}>' instead: its Buffer deep-copies mv elements soundly`,
					param.start,
				);
			}
		}
		// Only require explicit 'mv' keyword at the call site when the
		// parameter is a class type OR a mv value struct (List/Map/…,
		// whose auto-init/mv param semantics byte-copy the argument into a
		// field) AND the argument is an OWNED variable (has a name to
		// invalidate). For temporaries (function call results, literals),
		// non-mv types, and BORROW variables (which cannot be moved
		// soundly — see the shared-ownership check below), mv is implicit, a
		// no-op, or the borrow check below fires first.
		const param_is_class =
			!!func_param.type.name &&
			(is_class_type(func_param.type.name, status) ||
				// B4: a trait-typed mv param owns the box — same ownership
				// vocabulary as a class param (missing keyword is an error, the
				// donor is invalidated).
				!!status.traits.find((t) => t.name === func_param.type.name));
		// TRANSFER applies only where the callee actually seeds (a registered
		// free function — the move_owned stamp): for methods and mono
		// container clones the plain mv convention (callee deep-copies)
		// still governs, so their `mv T` params don't demand the keyword
		// for value-struct args.
		const param_transfers = !!(node as FunctionCallNode).move_owned_param_indices?.includes(i);
		const param_is_owning_struct =
			func_param.is_moved &&
			!func_param.type.is_nullable &&
			!!func_param.type.name &&
			(is_owning_struct_type_requiring_move(func_param.type, status) || param_transfers);
		const arg_is_variable = param.node_type === "value";
		const arg_is_owned_value = arg_is_variable && borrow_depth_of(param, status) === undefined;
		// A literal `null` aliases nothing — moving it is vacuous, so the
		// missing-mv demand does not apply (STRUCT_PLAN_3 B5/B6: a mv
		// struct's nullable class/Box field param is a `mv` param, and
		// `Node(1, null)` stays the sanctioned construction form). D3: a
		// string literal is likewise a fresh value with no donor to
		// invalidate — `Config("x")` must not demand `mv "x"`.
		const arg_is_fresh_literal =
			arg_is_variable &&
			((param as ValueNode).value === "null" ||
				(typeof (param as ValueNode).value === "string" &&
					(param as ValueNode).value.startsWith('"') &&
					(param as ValueNode).value.endsWith('"')));
		// A method call on a GENERIC instantiation (`map.set(...)` on a
		// `Map<string, int>`) resolves to the generic template with the type
		// args substituted in place — the callee body was checked against `T`
		// and keeps the copy convention (see function_is_generic_mono). The
		// resolved FunctionNode carries no scope back-pointer at check time,
		// so the receiver's instantiation is the signal.
		const param_is_mv_string =
			param_is_string_transfer(func, func_param) && !(target_type?.type_args?.length ?? 0);
		// A generic body is spelled once for every T, and checked again for each
		// one it is used with. Passing on a T that owns memory would empty the
		// caller's variable, so it has to be spelled `mv` there too; a string is
		// copied instead. The library's own containers are written for this. A
		// bounded body's own check demands it for its stand-ins, which own
		// memory (type_bounds.ts).
		const in_instance = !!status.is_mono_body_recheck && !is_stand_in(func_param.type.name);
		const demand_mv =
			!in_instance ||
			(!status.is_library_instance &&
				(func_param.type.name !== "string" || !!func_param.type.is_array));
		const generic_note = in_instance
			? ` — this generic is used with ${type_from_value_node(param, status)?.name}, which is moved, not copied, so the call would leave '${(param as ValueNode).value}' empty: declare it 'mv' and pass 'mv ${(param as ValueNode).value}', or pass a copy`
			: "";
		if (
			demand_mv &&
			func_param.is_moved &&
			!has_mov_keyword &&
			(param_is_class ||
				param_is_owning_struct ||
				// D3 transfer: the callee owns and FREES a `mv string` parameter,
				// so a bare owned-string donor must spell the transfer — a
				// silent borrow would hand the callee the caller's buffer (its
				// scope-exit free then double-frees). A literal is a fresh
				// value (the backends materialize an owned copy) and a hoisted
				// temp is dying anyway — neither demands the keyword.
				(param_is_mv_string && !arg_is_fresh_literal && param.node_type === "value")) &&
			arg_is_owned_value &&
			!arg_is_fresh_literal
		) {
			add_error(
				status,
				"missing_mv_keyword",
				`Missing 'mv' keyword for mv parameter '${func_param.name}'${generic_note}`,
				param.start,
			);
		} else if (
			demand_mv &&
			func_param.is_moved &&
			!has_mov_keyword &&
			arg_is_owned_value &&
			arg_is_owning_enum(param, status)
		) {
			// A `mv enum` owns its payloads: handing one to a `mv` parameter
			// (`list.push(ev)`, `channel.send(ev)`) moves it or copies it, and
			// the caller spells which.
			const name = (param as ValueNode).value;
			add_error(
				status,
				"missing_mv_keyword",
				`Missing 'mv' keyword for mv parameter '${func_param.name}' — pass 'mv ${name}' to move the enum in, or '${name}.copy()' to keep it`,
				param.start,
			);
		} else if (
			demand_mv &&
			func_param.is_moved &&
			!has_mov_keyword &&
			arg_is_owned_value &&
			param_is_mv_array(func_param.type) &&
			arg_is_owned_heap_array(param as ValueNode, status)
		) {
			// The callee owns and frees a `mv Array<T>` parameter, and the
			// caller frees its array at scope exit: a bare argument would hand
			// over the caller's buffer and free it twice. (A literal, a call
			// result or a fixed-size array is copied to a fresh heap array.)
			const name = (param as ValueNode).value;
			add_error(
				status,
				"missing_mv_keyword",
				`Missing 'mv' keyword for mv parameter '${func_param.name}' — pass 'mv ${name}' to move the array in, or '${name}.copy()' to keep it`,
				param.start,
			);
		} else if (!func_param.is_moved && has_mov_keyword) {
			add_error(
				status,
				"unexpected_mv_keyword",
				`Unexpected 'mv' keyword for non-mv parameter '${func_param.name}'`,
				param.start,
			);
		}
		// The callee only borrows it, and nothing has it afterwards.
		if (!func_param.is_moved) report_dropped_temporary(param, status);
		// mv is allowed on any type at the call site. The caller's variable is
		// invalidated when the parameter type is a class, a mv value struct,
		// or a `mv string` (the D3 transfer — see the branch below); for the
		// remaining non-mv types (int, plain struct, etc.), mv is a no-op.
		// `f(mv p)` of a borrowed `Array<T>` parameter: the caller still owns
		// (and frees) the buffer, so the callee taking it would double-free.
		if (has_mov_keyword && param_value && func_param.is_moved) {
			const donor_param = enclosing_function_param(status, param_value);
			if (
				donor_param &&
				!donor_param.is_moved &&
				!donor_param.is_self_param &&
				donor_param.type.storage_kind === "heap_array" &&
				!donor_param.type.is_ref &&
				!donor_param.type.is_view
			) {
				add_error(
					status,
					"cannot_move_borrowed_parameter",
					`'${param_value}' is borrowed from the caller and cannot be moved --> declare the parameter \`mv\``,
					param.start,
				);
			}
		}
		// `f(mv res)` of a match case binding: the scrutinee still owns the
		// payload and frees it at its own scope exit, so the callee would
		// free it a second time. (A bare `return res` transfers or copies.)
		if (has_mov_keyword && param_value) {
			const binding = status.values.findLast((v) => v.name === param_value);
			if (binding?.case_binding_of && type_owns_heap(binding.type, status)) {
				add_error(
					status,
					"borrows_payload_still",
					`'${param_value}' borrows its payload from ${binding.case_binding_of}, which still owns it, so it cannot be moved --> pass '${param_value}.copy()'`,
					param.start,
				);
			}
		}
		const is_borrowed_string =
			has_mov_keyword &&
			param.node_type === "value" &&
			reject_borrowed_string_move(param as ValueNode, status);
		// `f(mv r)` of a `ref` binding (an element borrow, a `with` binding):
		// the alias is not the owner — the slot still holds the value and its
		// owner frees it — so nothing can transfer through it.
		if (has_mov_keyword && param_value && func_param.is_moved) {
			const binding = status.values.findLast((v) => v.name === param_value);
			if (binding?.is_ref_binding && !is_borrowed_string) {
				add_error(
					status,
					"mv_of_ref",
					`'${param_value}' is a ref — mv the owner instead`,
					param.start,
				);
			}
		}
		if (has_mov_keyword && param_value && !node.swap_params?.has(i)) {
			if (
				// D3 argument transfer: `f(mv s)` into a `mv string` parameter
				// hands the buffer to the callee — the donor is invalidated the
				// same way a `var b = mv a` declaration invalidates `a`. Only a
				// NAMED donor is invalidated: a literal is a fresh value with
				// nothing to give up, and a hoisted `_param_N` temp dies with
				// the statement (the backends transfer its record instead).
				// (This MUST precede the owning-struct arm — `string` is a
				// declared mv struct, so that arm would claim it and skip the
				// string-specific borrow check.)
				param_is_mv_string &&
				param.node_type === "value"
			) {
				const raw = (param as ValueNode).value;
				const is_fresh_literal =
					typeof raw === "string" && raw.startsWith('"') && raw.endsWith('"');
				const is_hoisted_temp = typeof raw === "string" && raw.startsWith("_param_");
				if (!is_fresh_literal && !is_hoisted_temp) {
					// A bare (non-`mv`) string parameter of the enclosing
					// function is a borrow of the caller's buffer: there is
					// nothing to transfer, and the copy must be spelled.
					const donor_param = enclosing_function_param(status, param_value);
					if (
						donor_param &&
						!donor_param.is_moved &&
						!donor_param.is_self_param &&
						donor_param.type.name === "string" &&
						!donor_param.type.is_view &&
						!donor_param.type.is_ref &&
						!donor_param.type.is_array
					) {
						add_error(
							status,
							"borrowed_parameter_transfer",
							`cannot transfer ownership out of parameter '${param_value}' — a bare string parameter is a borrow; declare it 'mv' (and pass it with 'mv' at the call site), or use '${param_value}.copy()'`,
							param.start,
						);
					} else if (!is_moved(param_value, status)) {
						enforce_root_not_frozen(param_value, status, param.start);
						move_variable(param_value, status);
					}
				}
			} else if (
				func_param.type.name &&
				// A field argument (`mv obj.field`) is checked below as a field
				// move; it never moves the whole root.
				!(
					param.node_type === "access" && (param as AccessNode).access.node_type === "access_field"
				) &&
				(is_class_type(func_param.type.name, status) ||
					// B4: a trait-typed mv param takes the box — the donor is
					// invalidated (a concrete donor's bytes were boxed; a trait
					// donor's handle was transferred).
					!!status.traits.find((t) => t.name === func_param.type.name) ||
					(func_param.is_moved &&
						(is_owning_struct_type(func_param.type, status) || arg_is_owning_enum(param, status))))
			) {
				// B3: a bare (non-`mv`) parameter of an owning mv struct type is
				// a borrow — moving it into an owning parameter has no ownership
				// to give.
				const transfer_error = borrowed_whole_move_error(
					enclosing_param_or_self(status, param_value),
					status,
				);
				if (transfer_error) {
					add_error(status, "borrowed_parameter_transfer", transfer_error, param.start);
				} else {
					// R3: a frozen root (borrowed by a spawned task until the
					// `async` block exits) cannot be mutable-passed — the callee
					// could write through it mid-task.
					enforce_root_not_frozen(param_value, status, param.start);
					move_variable(param_value, status);
				}
			}
		}
		if (
			has_mov_keyword &&
			!node.swap_params?.has(i) &&
			param.node_type === "access" &&
			(param as AccessNode).access.node_type === "access_field"
		) {
			const access = param as AccessNode;
			const field_type = type_from_value_node(access.access, status);
			if (field_type.name && is_class_type(field_type.name, status)) {
				const field_name = (access.access as AccessFieldNode).name;
				add_error(
					status,
					"cannot_mv_class_field_out",
					`cannot mv '${field_name}' out of struct — struct owns its class fields`,
					param.start,
				);
			} else if (
				field_type.name &&
				!field_type.is_nullable &&
				(is_owning_struct_type_requiring_move(field_type, status) ||
					// A pass-by-value mv struct field transferred with
					// `mv` (to a seeding callee — param_transfers) hands its
					// string ownership to the callee while the field's own
					// records stay live on the struct — the same
					// dangling-field hazard, so the same swap rule.
					(param_transfers && is_pass_by_value_owning_struct(field_type, status)))
			) {
				// The mv-struct counterpart of the class rule above: a
				// bare `mv obj.field` leaves the field moved-out (its
				// backing storage now owned by the destination) — the field
				// must be revalidated with a swap.
				const field_name = (access.access as AccessFieldNode).name;
				const partial = func_param?.is_moved ? check_partial_move(param, status) : undefined;
				if (partial?.error) {
					const { code, message } = partial.error;
					add_error(status, code, message, param.start);
				} else if (!partial) {
					add_error(
						status,
						"cannot_mv_owning_field_out",
						`cannot mv '${field_name}' out of struct by value — it owns heap resources; use 'mv ... swap <replacement>' to revalidate the field`,
						param.start,
					);
				}
			} else if (
				// B4/T2: boxing a FIELD into a `mv Trait` param would share
				// the field's owned state between the box and its owner.
				!!func_param &&
				!!status.traits.find((t) => t.name === func_param.type.name) &&
				func_param.is_moved &&
				is_value_struct_conformer(field_type.name, func_param.type.name!, status)
			) {
				add_error(
					status,
					"boxing_owns_instance",
					`boxing owns its instance — mv the value, or copy it ('.copy()')`,
					param.start,
				);
			}
		}
		// Copying a mv value struct OUT of a field into a byte-copying
		// (`mv`) parameter without the mv machinery would leave the field
		// and the destination co-mv the backing storage — the same
		// double-free the declaration-level field-copy check rejects. The
		// mv keyword alone doesn't help (a bare `mv obj.field` leaves the
		// field moved-out — rejected above), so the escape hatches are the
		// swap form and a deep `.copy()`. (The old temp-rooted read
		// exemption — `pairs.at(i)._1` into an mv param riding the dying
		// temp — is RETIRED: Map's pairs init, its one user, now
		// mv-destructures each pair into bindings, an explicit chain whose
		// string bindings lower as the borrow-copy convention.)
		//
		// The synthesized `copy` body's shell-ctor call is exempt
		// (`synthesized_copy_ctor`): it constructs a FRESH instance —
		// there is no displaced value to double-free and no source field
		// loses ownership (string ctor params strdup; container/struct
		// params alias into the fresh seed only until the per-field stores
		// below overwrite them).
		if (
			func_param.is_moved &&
			!has_mov_keyword &&
			!node.swap_params?.has(i) &&
			param_is_owning_struct &&
			!(node as FunctionCallNode).synthesized_copy_ctor &&
			param.node_type === "access" &&
			(param as AccessNode).access.node_type === "access_field"
		) {
			const field_name = ((param as AccessNode).access as AccessFieldNode).name;
			add_error(
				status,
				"cannot_copy_field",
				`cannot copy field '${field_name}' into parameter '${func_param.name}' by value — it owns heap resources; use 'mv ... swap <replacement>' or .copy()`,
				param.start,
			);
		}
		// Storing a BORROWED class/trait value into a `mv T` slot would
		// create shared ownership: the destination container's `#destroy`
		// (HandleBuffer-backed for class/trait element types) frees the
		// pointer per-element, but the borrow's source still references the
		// same instance — a runtime double-free (SIGABRT) when the source
		// is later destroyed. The same holds for a `mv` VALUE-STRUCT
		// parameter: the argument's bytes alias resources the source owner
		// still destroys (the `List<Own>.at()` pure borrow). Reject at check
		// time — the argument must be an OWNED value: an owned local, a
		// constructor call, or a `mv out T` accessor result (e.g. `.pop()`,
		// `Buffer.move_T(i)`). `swap` is exempt — the swap expression
		// replaces the source in scope, so the mv is sound even when the
		// lvalue reads as a borrow (e.g. `dst.push(mv src.field swap fresh)`).
		const param_struct = func_param.type.name
			? structs_named(status.structs, func_param.type.name).find(
					(s) => !s.is_simple_type && !s.is_generic,
				)
			: undefined;
		const param_takes_ownership =
			(func_param.type.name && is_owning_ref_type(func_param.type.name, status)) ||
			(!!param_struct && !param_struct.is_class && param_struct.is_owning === true);
		if (func_param.is_moved && !node.swap_params?.has(i) && param_takes_ownership) {
			const arg_borrow_depth = borrow_depth_of(param, status);
			if (arg_borrow_depth !== undefined) {
				add_error(
					status,
					"cannot_mv_borrowed",
					`Cannot mv a borrowed value into mv parameter '${func_param.name}' — ` +
						`it would create shared ownership (the destination frees the pointer on destroy, ` +
						`leaving the borrow's source dangling). Pass an owned value: a fresh constructor, ` +
						`an owned local, or a 'mv out T' accessor result (e.g. .pop() or items.move_T(i)).`,
					param.start,
				);
			}
		}
		const swap_expr = node.swap_params?.get(i);
		if (swap_expr) {
			if (!has_mov_keyword) {
				add_error(status, "swap_requires_mv", `swap requires mv keyword`, swap_expr.start);
			} else {
				// B3: a bare (non-`mv`) parameter of an owning mv struct type is
				// a borrow — the swap cannot revalidate the CALLER's original,
				// so the transfer is unsound whatever it spells.
				const swap_param_error = borrowed_param_transfer_error(
					enclosing_function_param(status, param_value),
					status,
				);
				if (swap_param_error) {
					add_error(status, "borrowed_parameter_transfer", swap_param_error, param.start);
				}
				if (param.node_type === "access") reject_read_only_change(param, status, param.start);
				reject_swapped_field(param, status, param.start);
				check_node(swap_expr, status);
				const swap_type = type_from_value_node(swap_expr, status);
				check_type_and_value_match(
					param_type,
					swap_type,
					undefined,
					status,
					swap_expr.start,
					"swap",
				);
			}
		}
		// For variadic params, the packed array type is T[] but func_param.type is T
		let expected_type = func_param.type;
		if (func_param.is_variadic) {
			expected_type = new Type(func_param.type.name);
			expected_type.is_array = true;
		}
		// A func-typed parameter accepts a lambda: the merge above filled its
		// signature, and `check_type_and_value_match` can't compare func
		// signatures anyway (`type_from_value_node` of a func node is its
		// RETURN type, so it would report "int (expected func)").
		// The same false mismatch applies to a VALUE naming a func-typed
		// binding (`apply(f)` where `var func (out int) f = ...`): the
		// binding's StackValue.type is its return type — the signature rides
		// `func_params` — so skip the scalar comparison for it too. The
		// build passes the descriptor uniformly either way.
		const func_binding_name =
			param.node_type === "value" && typeof (param as ValueNode).value === "string"
				? (param as ValueNode).value
				: undefined;
		const arg_is_func_binding =
			!!func_binding_name &&
			status.values.findLast((v) => v.name === func_binding_name)?.func_params !== undefined;
		if (!(expected_type.name === "func" && (param.node_type === "func" || arg_is_func_binding))) {
			lift_literal_arms(param, expected_type);
			check_type_and_value_match(
				expected_type,
				is_branch_expression(param) ? type_from_value_node(param, status) : param_type,
				coercion_value(param, status, expected_type),
				status,
				param.start,
				"param",
			);
			if (func_param.is_moved) reject_borrowed_coalesce(param, status);
			// `f(if c -> 1 else -> null)`: an arm can be null.
			let value = param;
			while (value.node_type === "grouped") value = (value as GroupedNode).value;
			if (
				is_branch_expression(value) &&
				(param_type.is_nullable || param_type.is_nullable_array) &&
				!expected_type.is_nullable &&
				!expected_type.is_nullable_array &&
				expected_type.name === param_type.name
			) {
				add_error(
					status,
					"type_mismatch",
					`Type mismatch in param: ${type_name(param_type)} (expected ${type_name(expected_type)})`,
					param.start,
				);
			}
		}
		// A func-typed parameter's signature is compared against the
		// argument's (lambda, named function, or func-typed value) — the
		// scalar comparison above cannot do it (`type_from_value_node` of a
		// lambda is its RETURN type). An unresolvable argument signature is
		// skipped, never guessed.
		if (expected_type.name === "func") {
			check_func_argument_signature(func_param, param, status, param.start);
		}

		// A bare function name passed to a func-typed parameter: stamp the
		// resolution so the build materializes the closure descriptor at
		// this value site (CLOSURE.md). A func-typed LOCAL or PARAMETER of
		// the same name shadows the function table (methods are in it too) —
		// the arg must read its own descriptor, so no static materialization
		// is stamped.
		if (
			expected_type.name === "func" &&
			param.node_type === "value" &&
			!arg_is_func_binding &&
			!status.values.some((v) => v.name === param_value) &&
			!(param as unknown as { resolved_function?: unknown }).resolved_function
		) {
			const named = functions_named(status, param_value).at(-1);
			if (named) {
				(param as unknown as { resolved_function?: unknown }).resolved_function = named;
				demand_body(named);
			}
		}

		// A RAW `T[]` param given an array with no compile-time length (a heap
		// array) reads its length from the heap header on C, while a
		// length-stamped param bakes the stamp in. One param can't serve both
		// kinds of caller: the stamp would misread the heap array's length (or
		// the header read would run off a stack array). Reject the mix in
		// either order.
		const raw_array_param =
			func_param.type.is_array && !is_heap_array_type(func_param.type) && !func_param.is_variadic;
		if (raw_array_param && param_type.is_array && !param_type.length) {
			if (func_param.type.length) {
				add_error(
					status,
					"array_parameter_unknown_length",
					`Call passes an array of unknown length to array parameter '${func_param.name}' ` +
						`whose compile-time length is ` +
						`${String((func_param.type.length as ValueNode).value)} — the raw array ABI ` +
						`carries no runtime length, so one parameter serves one compile-time length; ` +
						`use Array<${func_param.type.name}> for varying lengths`,
					param.start,
				);
			} else {
				func_param.unsized_array_caller = true;
			}
		}
		if (
			raw_array_param &&
			param_type.is_array &&
			param_type.length &&
			func_param.unsized_array_caller
		) {
			add_error(
				status,
				"array_parameter_length_mismatch",
				`Call passes ${String((param_type.length as ValueNode).value)} elements to array ` +
					`parameter '${func_param.name}', which another call passes an array of unknown ` +
					`length — the raw array ABI carries no runtime length, so one parameter serves ` +
					`one compile-time length; use Array<${func_param.type.name}> for varying lengths`,
				param.start,
			);
		} else if (param_type.is_array && param_type.length && !func_param.is_variadic) {
			// Stamp the caller's compile-time `length` onto the callee param so
			// field/constructor length knowledge propagates (e.g. `c.items`
			// after `Container(Array("a","b"))` → `c.items.length == 2`, which
			// discharges `.at(i)` bounds). Variadic params are excluded: their
			// count legitimately varies per call (the hidden `_<name>_len`
			// carries the runtime length).
			//
			// For a HEAP `Array<T>` param the stamp is a BOUND-DISCHARGE HINT
			// only: the `Array_<T>` ABI carries the runtime length, so the
			// builds never bake the stamp into codegen (the for-of desugar
			// explicitly refuses it; `.length`/`.at` dispatch runtime). A
			// second call site passing a DIFFERENT literal length therefore
			// doesn't reject the call — it DROPS the hint (the param's length
			// is no longer known), so later `.at(i)` proofs fall back to
			// runtime-checked alternatives. The FIRST call site keeps its
			// discharged proofs, which is sound: its argument's length equaled
			// the stamp when they were made.
			//
			// A RAW `T[]` param is different: the raw array ABI carries no
			// runtime length, so the builds bake the stamp into the callee's
			// loops, bounds checks and per-call materializations. A conflicting
			// length would run the callee with a stale bound — reading past a
			// shorter caller's array (the `_platform_memmove` SIGSEGV class) or
			// truncating it silently. Reject the conflict: one unsized `T[]`
			// param serves exactly one compile-time length across its call
			// graph; runtime-varying lengths need `Array<T>`.
			if (!func_param.type.length) {
				func_param.type.length = param_type.length;
			} else {
				const stamped = String((func_param.type.length as ValueNode).value);
				const incoming = String((param_type.length as ValueNode).value);
				if (stamped !== incoming) {
					if (is_heap_array_type(func_param.type)) {
						func_param.type.length = undefined;
					} else {
						add_error(
							status,
							"array_parameter_length_mismatch",
							`Call passes ${incoming} elements to array parameter '${func_param.name}' ` +
								`whose compile-time length is ${stamped} — the raw array ABI carries no ` +
								`runtime length, so one parameter serves one compile-time length; ` +
								`use Array<${func_param.type.name}> for varying lengths`,
							param.start,
						);
					}
				}
			}
		}

		// Collect argument for constraint evaluation
		constraint_nodes.set(argument_name(func_param.name), param);
		constraint_args.push(
			passed ?? value_facts(param, param_type, argument_name(func_param.name), status),
		);
		if (has_constraint) {
			given.push({
				at: constraint_args.length - 1,
				arg: param,
				type: param_type,
				is_copy: !!passed || can_save(param_type),
			});
		}

		// Evaluate constraints that reference this or earlier parameters
		// (skipped for array-destructuring `.at(i)` calls — the index is a
		// compile-time constant the programmer chose positionally).
		if (func_param.constraint && !(node as AccessFunctionCallNode).skip_bounds_check) {
			check_constraint(func_param, func_param.constraint, param);
		}

		// Borrow-position `to_string()` elision (STRING_PLAN tranche 3): when
		// the argument is `X.to_string()` on an owned string, this parameter is
		// a plain `string` (a borrow), and the interprocedural scan proves the
		// callee can't reach the bytes through it, mark the call and keep the
		// argument inline — the backends pass the receiver's pair straight
		// through, skipping the strdup and the hoisted temporary's free.
		if (
			param.node_type === "access" &&
			maybe_mark_borrow_to_string_arg(param, func_param, func, i, node, status)
		) {
			continue;
		}

		// STRUCT_PLAN_3 B4 — trait objects box at the boundary. A value-struct
		// conformer argument is accepted at every trait position:
		//   - a BARE `Trait` param (a read-only borrow, B3) takes a pointer to
		//     a caller-side stack copy for the call (T3: zero malloc) — the
		//     hoisted temp below keeps the CONCRETE type so it lowers as a
		//     stack struct;
		//   - a `mv Trait` param takes ownership of a HEAP box (T2) — the
		//     hoisted temp keeps the trait type so it lowers as a box, and the
		//     arg is stamped mv-owned below (the box owns the transferred
		//     string records);
		//   - a `ref Trait` param (HANDLERS.md Stage 3, the up-call owner) is
		//     a borrow OF THE CONFORMER INSTANCE: the instance's first word is
		//     its vtable — exactly the trait handle shape — so the caller
		//     passes the instance's address and the callee dispatches through
		//     it. No box, no copy, nothing stored; the borrow's obligations
		//     are the ordinary `ref` ones (mutable access for the call, no
		//     escape), enforced by the shared ref-argument checks below.
		const callee_param_is_trait =
			!!func_param && !!status.traits.find((t) => t.name === func_param.type.name);
		if (
			callee_param_is_trait &&
			!func_param.type.is_array &&
			is_value_struct_conformer(param_type.name, func_param.type.name!, status)
		) {
			if (func_param.is_moved) {
				// A `mv Trait` param owns the box: transfer semantics. Stamp
				// mv-owned so the builds drop the donor's string records
				// (the box owns them now) and invalidate the donor.
				if (!(node as FunctionCallNode).move_owned_param_indices)
					(node as FunctionCallNode).move_owned_param_indices = [];
				if (!(node as FunctionCallNode).move_owned_param_indices!.includes(i))
					(node as FunctionCallNode).move_owned_param_indices!.push(i);
			}
		}

		// The in-place construction guarantee (container-push
		// tranche): an `items.push(<call>)` argument — a direct call of the
		// element type — is constructed directly into the container's fresh
		// slot (`List_reserve`, then the result written at `items.data[
		// length]`, then `length += 1`), so no `_param_N` temp home, no
		// callee-side slot copy, and no temp free. The donor form —
		// `var p = <call of T>` immediately followed by `items.push(mv p)`,
		// p otherwise unused — constructs the DECLARATION's initializer into
		// the slot the same way and lowers the push to the length bump
		// alone: the two spellings of the idiom converge on identical code.
		// The stamps carry the decision to both backends, which re-derive
		// the mechanical facts through build_common/in_place_push.ts so the
		// lowers can't drift from this decision. Every clause below closes a
		// hole documented in in_place_push.ts.
		// The count push's `out: self.<field> += 1` names; the lowering bumps it.
		const push_bump_field = func.name === "push" ? bumped_count_field(func) : undefined;
		const in_place_container =
			// The container push: the `push` of an `Appendable<T>` conformer
			// (core/System/Appendable.nm, internal to System: List and
			// StableList). The trait supplies the primitives the lowering
			// calls — `reserve` (growth) and `append_slot_ptr` (the raw
			// append-slot address) — and push's own `out: self.length += 1`
			// names the count the commit bumps. The resolved callee is a mono
			// clone whose `scope` back-pointer may be unset, so the container
			// is identified through the RECEIVER's type.
			func.name === "push" &&
			func.params.length === 2 &&
			func_param === func.params[1] &&
			func_param.is_moved &&
			conforms_to(target_type?.name, "Appendable", status) &&
			!!push_bump_field &&
			// The bumped count is one of the container's own fields.
			!!structs_named(status.structs, target_type?.name)
				.at(0)
				?.fields.some((f) => f.name === push_bump_field) &&
			// Statement position: push is void, but the emission is a
			// multi-statement splice — only a bare statement hosts it.
			in_statement_position(node, status) &&
			// Bare-local or `self.<field>` receiver (see in_place_receiver_ok).
			in_place_receiver_ok(self_value, self_path, self_target, status, true);
		// The in-place STORE siblings (`lst.set(i, f(x))`, `buf.set(i, f(x))`,
		// `map.set(k, f(x))`): the value parameter is the LAST parameter, the
		// earlier arguments (the index / the key) keep their ordinary lowering
		// and precede the value in evaluation order, and the receiver's type
		// declares the slot primitive the splice calls:
		// - `slot_ptr` — a List/Buffer-shaped container: the splice computes
		//   element i's address, reclaims the displaced value through it (the
		//   destroy half of replace), and constructs straight into the slot.
		// - `set_slot_ptr` — a Map-shaped container: the primitive runs the
		//   whole set preamble + probe with the KEY, does the insert
		//   bookkeeping (or reclaims the displaced value via
		//   `values.destroy_at`), and returns the value slot's address.
		// The bounds proof the ordinary `set` call carries (List.set's
		// `i < self.length` constraint) was discharged for THIS call site
		// earlier in the argument loop, so the raw splice keeps it. The
		// displaced value is reclaimed before the constructing call runs —
		// the same accepted window the push splice opened for aliased
		// re-entry through a bare-value argument.
		const in_place_store_struct = target_type?.name
			? structs_named(status.structs, target_type?.name).at(0)
			: undefined;
		// An `Array<T>` receiver (`Array.with(...)` results, array literals,
		// and `T[N]` locals) parses to the ELEMENT type with `is_array` — there
		// is no `Array` struct instance to look methods up on, so the slot
		// contract is the builtin element-slot one (the backends compute the
		// element's address inline; heap and inline array storage both
		// supported). This is the same in-place store contract as the
		// List/Buffer families: `set(i, f(x))` constructs the value argument
		// straight into element i, reclaiming the displaced slot first.
		const in_place_store_is_array = !!target_type?.is_array;
		// A struct container states the slot contract by conforming to a
		// System trait: `SlotStorable<T>` (its `set(i, v)` stores into
		// `slot_ptr(i)`: List, StableList, Buffer) or `KeyBorrowable<K, V>`
		// (its `set(k, v)` stores into `set_slot_ptr(k)`: Map). The call must
		// be the receiver's implementation of that trait's `set`.
		const in_place_store_trait = (trait: string, prim: string): boolean =>
			implements_trait_method(in_place_store_struct?.name, trait, func.name, status) &&
			func.name !== prim &&
			!!in_place_store_struct?.functions.some((f) => f.name === prim && f.has_body);
		const in_place_store_receiver_ok =
			in_statement_position(node, status) &&
			// Array receivers keep the bare-local rule (the element-base math
			// is name-keyed in both backends); struct containers take the
			// field-path tranche too.
			in_place_receiver_ok(self_value, self_path, self_target, status, !in_place_store_is_array);
		// `set_slot_ptr` borrows the key and copies it in, where `set` takes a
		// struct key over from its `mv` argument: a struct key goes through `set`.
		const key_type = func.params[1]?.type.name;
		const struct_key = structs_named(status.structs, key_type).some(
			(s) => !s.is_simple_type && !s.is_class,
		);
		const in_place_store_kind: "slot_ptr" | "set_slot_ptr" | undefined =
			(in_place_store_is_array ? func.name === "set" : true) &&
			func_param === func.params[func.params.length - 1] &&
			// The mv requirement belongs to the container families whose `set`
			// takes ownership (List/Buffer/Map store a `mv` value and deep-copy
			// it). Array.set takes a BORROW and deep-copies into the slot; the
			// stamped lowering bypasses the callee entirely (the producer's
			// result IS the slot's new value, the displaced value reclaimed
			// first), so the parameter's declaration mode is irrelevant there
			// — the container's slot contract is what the splice relies on.
			(func_param.is_moved || in_place_store_is_array) &&
			!func_param.is_variadic &&
			node.params.length === func.params.length - 1 &&
			in_place_store_receiver_ok
				? in_place_store_is_array
					? "slot_ptr"
					: in_place_store_trait("KeyBorrowable", "set_slot_ptr")
						? struct_key
							? undefined
							: "set_slot_ptr"
						: in_place_store_trait("SlotStorable", "slot_ptr")
							? "slot_ptr"
							: undefined
				: undefined;
		// The value-producing call quality gate, shared by the direct form's
		// argument and the donor declaration's initializer: a body (foreign
		// callees keep the hoisted path), no by-reference plumbing, no
		// magic-ctor shape (a VALUE-STRUCT constructor is sanctioned — see
		// ctor_shape_struct), and every argument an approved tree
		// (in_place_arg_tree_ok — a `bl` inside the tree is fine, the call
		// emitter re-presets the spilled sret destination per argument; a
		// struct-returning nested call or a container-aliasing access is
		// not).
		// A constructor-shaped call (`Res(7)` — the name resolves to a value
		// struct) is the DOMINANT push-argument shape: it lowered as ctor
		// sret into a `_param_N` temp → push-callee memcpy temp→slot → temp
		// teardown. The callee is the struct's `#init` (auto-generated or
		// user-written) and always emits, so the foreign-callee has_body gate
		// doesn't apply; both backends construct the result straight into the
		// preset destination — the same mechanism `Box<T>(T(...))` already
		// uses for the box slot (box_ctor_direct_ctor_arg). Generics are
		// excluded: `in_place_element_ok` never admits a generic element, so
		// a generic-body ctor has no in-place destination to match.
		const ctor_shape_struct = (call: FunctionCallNode): StructNode | undefined =>
			structs_named(status.structs, call.name).find(
				(s) => !s.is_simple_type && !s.is_class && !s.is_generic,
			);
		const in_place_call_ok = (call: FunctionCallNode | undefined): boolean =>
			!!call &&
			// A ctor's emission is unconditional; every other callee must have
			// a body (foreign callees keep the hoisted path).
			(!!ctor_shape_struct(call) || !!call.resolved_function?.has_body) &&
			!call.ref_param_indices?.length &&
			!call.field_overrides?.length &&
			!call.is_thread_ctor &&
			!call.is_fiber_ctor &&
			!call.is_awaitable_ctor &&
			// A tuple literal's string elements aren't uniformly owned (a
			// literal element is static text): the hoisted path copies them
			// at the move, an in-place construction would store them raw.
			!(
				call.name.startsWith("_Tuple_") &&
				structs_named(status.structs, call.name)
					.at(0)
					?.fields.some((f) => f.type.name === "string")
			) &&
			// Non-ctor callees keep the struct-name exclusion; a ctor of the
			// element type is the sanctioned shape (its result type IS the
			// element type — checker-enforced by the param match above).
			(!structs_named(status.structs, call.name).at(0) || !!ctor_shape_struct(call)) &&
			call.params.every((a) => in_place_arg_tree_ok(a, status.structs)) &&
			// String or value-struct elements own heap bytes a temp would have
			// freed at scope exit — the classes the guarantee is for.
			(param_type.name === "string" ||
				!!structs_named(status.structs, param_type.name).find(
					(s) => !s.is_simple_type && !s.is_class,
				));
		const in_place_push =
			in_place_container &&
			// The callee-side element type gates too: a `mv Trait` push param
			// stores a boxed handle per slot — an argument whose CONCRETE
			// type is a value struct (`pets.push(Dog("Rex"))` into
			// `List<Speaker>`) must keep the hoisted + boxing path, never
			// construct into the handle slot.
			in_place_element_ok(func_param.type, status.structs) &&
			// The argument expression is a direct call (a method call arrives
			// as an `access` node and keeps the hoisted path — its receiver
			// could alias the container) of the element type...
			param.node_type === "func_call" &&
			in_place_element_ok(param_type, status.structs) &&
			in_place_call_ok(param as FunctionCallNode) &&
			!node.swap_params?.has(i);
		if (in_place_push) {
			(node as AccessFunctionCallNode).in_place_push_index = i;
			(node as AccessFunctionCallNode).in_place_push_bump_field = push_bump_field;
		}
		// The store sibling: same value-argument quality gate, stamped with
		// the slot primitive kind (see the container gate above).
		const in_place_store =
			in_place_store_kind !== undefined &&
			in_place_element_ok(func_param.type, status.structs) &&
			param.node_type === "func_call" &&
			in_place_element_ok(param_type, status.structs) &&
			in_place_call_ok(param as FunctionCallNode) &&
			!node.swap_params?.has(i);
		if (in_place_store) {
			(node as AccessFunctionCallNode).in_place_push_index = i;
			(node as AccessFunctionCallNode).in_place_store_kind = in_place_store_kind;
		}
		// The donor form: a bare `mv p` whose declaration is the immediately
		// preceding statement and whose initializer passes the same call
		// gates. The declaration is stamped to construct into the slot; the
		// push lowers to the length bump. Single use is counted over the
		// whole enclosing function (name-based, shadowing-conservative —
		// forward.ts's counting discipline).
		const in_place_donor =
			!in_place_push &&
			in_place_container &&
			// The donor stamps carry the same receivers the direct form takes
			// (bare local, or a field path the backends re-derive from the
			// stamp) — the declaration constructs into the slot; the push is
			// the length bump.
			in_place_receiver_ok(self_value, self_path, self_target, status, true) &&
			!node.swap_params?.has(i) &&
			has_mov_keyword &&
			param.node_type === "value" &&
			typeof (param as ValueNode).value === "string" &&
			// The same callee-side element gate as the direct form (a
			// trait-typed push param stores boxed handles, not raw values).
			in_place_element_ok(func_param.type, status.structs) &&
			in_place_element_ok(param_type, status.structs) &&
			in_place_call_ok(
				(preceding_statement(node, status) as DeclarationNode | undefined)?.value as
					| FunctionCallNode
					| undefined,
			);
		if (in_place_donor) {
			const decl = preceding_statement(node, status) as DeclarationNode;
			if (
				decl.name === (param as ValueNode).value &&
				(decl.declaration === "var" || decl.declaration === "const") &&
				decl.value?.node_type === "func_call" &&
				!decl.in_place_push_slot &&
				value_use_count(decl.name, enclosing_function_node(status)) === 1
			) {
				const donor_path = in_place_receiver_path(self_target);
				decl.in_place_push_slot = {
					receiver: self_value!,
					container: target_type!.name,
					receiver_field_path: donor_path?.fields.length ? donor_path.fields : undefined,
				};
				(node as AccessFunctionCallNode).in_place_donor_name = decl.name;
				(node as AccessFunctionCallNode).in_place_push_bump_field = push_bump_field;
			}
		}

		// Any other string pushed: a call the direct form doesn't take (a
		// method, `+`, an interpolation) is about to be held in a temp, and a
		// `mv` name gives its bytes up. Either can hand them to the slot.
		if (
			!in_place_push &&
			in_place_container &&
			(node as AccessFunctionCallNode).in_place_donor_name === undefined &&
			func_param.type.name === "string" &&
			in_place_element_ok(func_param.type, status.structs) &&
			param_type.name === "string" &&
			in_place_element_ok(param_type, status.structs) &&
			(has_mov_keyword || param.node_type !== "value") &&
			!node.swap_params?.has(i)
		) {
			(node as AccessFunctionCallNode).string_take_index = i;
			(node as AccessFunctionCallNode).in_place_push_bump_field = push_bump_field;
		}

		// STRUCT_PLAN_3 Box elision: a `Box<T>(T(...))` argument — a direct
		// constructor of the wrapped type — is built DIRECTLY into the freshly
		// malloc'd box slot by both backends, so the argument needs no hoisted
		// `_param_N` storage to take an address of. Skipping the hoist hands
		// the raw func_call to the builds' construct-in-place path and elides
		// the intermediate struct copy (the elided temp never exists, so the
		// destroyed-donor rules are trivially satisfied).
		// A plain variable (or field read) handed to an owning struct's
		// `Array<T>` field would share its buffer — both owners free it.
		if (
			func_param?.takes_array_buffer &&
			!param.is_moved &&
			!node.move_param_indices?.includes(i) &&
			((param.node_type === "value" && /^[A-Za-z_]\w*$/.test((param as ValueNode).value)) ||
				(param.node_type === "access" &&
					(param as AccessNode).access.node_type === "access_field")) &&
			type_from_value_node(param, status)?.storage_kind === "heap_array"
		) {
			const fix =
				param.node_type === "value"
					? `transfer it with \`mv ${(param as ValueNode).value}\``
					: "pass a fresh array (e.g. `Array.with(…)`)";
			add_error(
				status,
				"constructor_shares_array",
				`Passing this array to '${func_param.name}' would share its buffer with the new struct --> ${fix}`,
				param.start,
			);
		}
		const box_ctor_in_place_arg =
			is_box_type((node as FunctionCallNode).name, status.structs) &&
			!!func_param &&
			!func_param.type.is_ref &&
			param.node_type === "func_call" &&
			(param as FunctionCallNode).name === func_param.type.name &&
			!!status.structs.find(
				(s) => s.name === (param as FunctionCallNode).name && !s.is_simple_type && !s.is_class,
			);
		// The sret-call sibling: `Box<T>(make_t(...))` builds the call's
		// result straight into the box slot through the call emitter's x8
		// preset window, the mechanism an in-place push uses. Same argument
		// gates as the push form; the result must be exactly the wrapped
		// (non-generic) value struct.
		const box_call_in_place_arg =
			!box_ctor_in_place_arg &&
			is_box_type((node as FunctionCallNode).name, status.structs) &&
			node.params.length === 1 &&
			!!func_param &&
			!func_param.type.is_ref &&
			param.node_type === "func_call" &&
			!status.structs.find((s) => s.name === (param as FunctionCallNode).name) &&
			!!param_type &&
			param_type.name === func_param.type.name &&
			!param_type.is_nullable &&
			!param_type.is_array &&
			!!structs_named(status.structs, func_param.type.name).find(
				(s) => !s.is_simple_type && !s.is_class && !s.is_generic,
			) &&
			in_place_call_ok(param as FunctionCallNode) &&
			!node.swap_params?.has(i);
		if (box_call_in_place_arg) {
			(node as FunctionCallNode).box_in_place_call = true;
		}
		// A value-struct conformer stored into a TRAIT array's slot
		// (`shapes.set(i, Rect(4, 4))`): the slot holds a boxed handle and
		// owns it, so the value is hoisted into a trait-typed temp (a heap
		// box, as for a `mv Trait` param) that moves into the slot.
		const trait_slot_box =
			func.name === "set" &&
			i === node.params.length - 1 &&
			!!target_type?.is_array &&
			target_type.storage_kind === "stack_array" &&
			!target_type.elem &&
			!target_type.is_array_heap &&
			!target_type.is_view &&
			!!status.traits.find((t) => t.name === target_type.name) &&
			!!param_type?.name &&
			is_value_struct_conformer(param_type.name, target_type.name, status);
		if (
			(param.node_type !== "value" ||
				trait_slot_box ||
				is_heap_array_var_copy(param, func_param, param_type, status)) &&
			// A lambda argument is a constant function address, not an
			// evaluated value — hoisting it into a `_param_N` temp would type
			// the temp as the lambda's RETURN type and store a truncated
			// pointer. The backends emit the function's address at the call
			// site directly.
			param.node_type !== "func" &&
			!has_ref_keyword &&
			!node.swap_params?.has(i) &&
			!box_ctor_in_place_arg &&
			!box_call_in_place_arg &&
			!in_place_push &&
			!in_place_store &&
			!fixed_array_field_arg(param, func_param?.type, status) &&
			!(i === (node as FunctionCallNode).variadic_param_index && param.node_type === "array")
		) {
			const declaration_name = `_param_${status.var_name_counter.value++}`;
			const hoisted = new DeclarationNode(
				param.start,
				"private",
				"const",
				declaration_name,
				param_type,
				param,
			);
			if (!func_param?.is_moved && borrows_coalesce(param, status)) {
				hoisted.transferred_to_outer = true;
			}
			// An array-literal or range-literal argument bound to a heap
			// `Array<T>` param (mono `Array_<T>` struct exists) must be
			// materialised as a HEAP array: the build promotes the param to
			// `struct Array_<T>*`, so the hoisted temp's stack array would
			// mismatch the expected struct pointer. Mark the temp and drop the
			// compile-time `length` from its type (the build recomputes the
			// element count from the literal's values / the range bounds). Raw
			// `T[]` params keep the stack-array temp.
			const param_is_heap_array = is_heap_array_type(func_param?.type);
			const arg_is_array_like = param.node_type === "array" || param.node_type === "range";
			// The marked temp is a heap `Array_<T>` at runtime; stamp
			// `storage_kind: "heap_array"` so the build recognises it
			// deterministically (the `array_struct_name` gate is now
			// storage-kind-based, not mono-existence).
			const heap_temp_type = (name: string): Type => {
				const t = new Type(name);
				t.storage_kind = "heap_array";
				return t;
			};
			// A NESTED-array param (`int[][]`, `int[2][]`) keeps its full elem
			// chain on the hoisted temp — the slots are row pointers, so a
			// flattened elem type would materialize the rows as scalars.
			const heap_temp_type_of = (param_t: Type): Type =>
				param_t.elem ? clone_type(param_t) : heap_temp_type(param_t.name);
			let hoisted_type = param_type;
			// STRUCT_PLAN_3 B4/T2: a value-struct conformer temp bound to a
			// `mv Trait` param must lower as a HEAP BOX (the callee frees
			// the pointer), not a stack struct — retype the temp to the trait.
			// A BARE trait param keeps the concrete type: the T3 stack-copy
			// convention passes its address, zero malloc.
			if (
				callee_param_is_trait &&
				func_param?.is_moved &&
				!func_param.type.is_array &&
				is_value_struct_conformer(param_type.name, func_param.type.name!, status)
			) {
				hoisted_type = clone_type(func_param.type);
				hoisted.type = hoisted_type;
			}
			if (trait_slot_box) {
				hoisted_type = new Type(target_type!.name);
				hoisted.type = hoisted_type;
			}
			// Static literal/range args (compile-time `length`) bound to a heap
			// `Array<T>` param are marked for heap materialisation. Dynamic
			// (runtime-bound) ranges carry no compile-time length and stay on
			// the stack-array path.
			if (arg_is_array_like && param_is_heap_array && param_type.length) {
				hoisted.is_heap_array_literal = true;
				hoisted_type = heap_temp_type_of(param_type);
				hoisted.type = hoisted_type;
			}
			// A stack-array VARIABLE arg (`sum(v)` where `v` is a
			// `var Array<int> v = [2,4,6]` local, recognised by its compile-time
			// `length`) bound to a heap `Array<T>` param is copied into a heap
			// `Array_<T>` temp. The copy is a scoped declaration, so the buffer
			// is auto-freed; the caller's stack array is untouched (mutation of
			// a heap param only applies to `ref` params, which never take this
			// copy path).
			else if (param_is_heap_array && param_type.length) {
				// Only a stack-array source needs the copy temp; an owned
				// call result already carries a heap buffer (classifying it as
				// a copy made stack_buffer leak the result). Both strip the
				// compile-time length from the heap temp type.
				if (!is_owned_array_call(param)) hoisted.is_heap_array_copy = true;
				hoisted_type = heap_temp_type_of(param_type);
				hoisted.type = hoisted_type;
			}
			// A borrowed temp can't outlive the call: its buffer can live in
			// the caller's frame (no malloc, no free).
			if (
				(hoisted.is_heap_array_literal || hoisted.is_heap_array_copy) &&
				!trait_slot_box &&
				stack_array_arg(func_param, param_type)
			) {
				hoisted.stack_buffer = true;
			}
			status.allocations.push(hoisted);
			node.params.splice(i, 1, new ValueNode(param.start, declaration_name, hoisted_type));
			// A temporary (e.g. a class constructor result) passed to a
			// signature-level `mv` param transfers ownership to the callee,
			// exactly like an explicit `mv var` argument. Record the index so
			// the build releases the hoisted temporary's anchor — otherwise the
			// instance is freed twice (once by the new owner, once by the
			// temporary's scope-exit cleanup).
			if (func_param?.is_moved || trait_slot_box) {
				// A heap `Array<T>` temp handed to a `mv` param (an owning
				// struct's auto-init field): the new owner frees the buffer,
				// so the temp's own scope-exit free is skipped.
				if (param_is_heap_array && !func_param.type.is_ref) hoisted.moved_to_owner = true;
				if (!(node as FunctionCallNode).move_param_indices)
					(node as FunctionCallNode).move_param_indices = [];
				if (!(node as FunctionCallNode).move_param_indices!.includes(i))
					(node as FunctionCallNode).move_param_indices!.push(i);
			}
		}
		if (position > 0) {
			const is_borrowed = (k: number): boolean => {
				const other = func.params[k + self_offset];
				return (
					!!node.ref_param_indices?.includes(k) ||
					!!node.move_param_indices?.includes(k) ||
					!!node.swap_params?.has(k) ||
					!!other?.is_ref ||
					!!other?.type.is_ref ||
					!!other?.is_moved
				);
			};
			const earlier = arg_order.slice(0, position);
			keep_arguments_first(node.params, i, earlier, hoisted_before_param, is_borrowed, status);
		}
	}
	enforce_async_scoped_receiver(node, func, self_offset, self_target, status);
	check_param_aliasing(node, func, places, self_target, status, written);
	check_global_arguments(node, func, places, written, self_target, target_type, status);
	check_relock(node, func, places, self_target, status);
	const starts_task = status.spawned_call === node;
	forget_globals_after_call(func, node.params, target_type, status, node.start, starts_task);
	check_zero_result(func, node.start, status);

	// Record known minimum capacity for Buffer after grow/alloc calls.
	// This lets subsequent `buf.store_int(0, …)` verify `0 < buf.cap`, and
	// also lets a hoisted `if i < buf.cap` guard discharge at compile time.
	// Covers void-style calls where the return value isn't captured. Resolve
	// the size argument through `numeric_interval` so that a `var` holding a
	// literal (e.g. `var int slot_count = 10; buf.alloc_int(slot_count)`)
	// propagates its numeric value — `const_value` is reserved for `const`
	// declarations, but a `var` initialized with a literal still gets a
	// point range `[n, n+1)` via `track_assignment_bounds`.
	// Match the generic `Buffer` (checked pre-mono on generic containers like
	// List<T>) as well as monomorphized names (Buffer_int, HandleBuffer_Animal)
	// seen on non-generic structs whose Buffer<T> fields are already rewritten.
	const is_bufferish =
		target_type?.name === "Buffer" ||
		target_type?.name === "HandleBuffer" ||
		!!target_type?.name?.startsWith("Buffer_") ||
		!!target_type?.name?.startsWith("HandleBuffer_");
	if (self_path && self_path !== "?" && is_bufferish && func.return_constraint) {
		const size_param = node.params[0];
		if (size_param) {
			const from_const = evaluate_numeric_or_bool(size_param, status);
			const size_val =
				typeof from_const === "number" ? from_const : numeric_interval(size_param, status)?.lower;
			if (typeof size_val === "number" && size_val > 0) {
				record_buffer_cap(self_path, size_val, status);
			}
		}
	}

	// `c = buf.copy()`: the copy's capacity EQUALS the source's known minimum
	// (Buffer.copy's contract), so the copy inherits the source's cap fact and
	// subsequent indexed accesses verify exactly like the original's —
	// otherwise a `.copy()`-initialized buffer could not be indexed at all
	// (no alloc/grow call ever seeded a fact for it).
	if (self_path && self_path !== "?" && is_bufferish && func.name === "copy") {
		const source_cap = lookup_buffer_cap(self_path, status);
		if (source_cap !== undefined) {
			const lhs_name = find_lhs_var_name(status, node);
			if (lhs_name) record_buffer_cap(lhs_name, source_cap, status);
		}
	}

	// Propagate return contract (`out TYPE: out < cap`) to the caller's LHS.
	// Walk up the stack to find the enclosing declaration/assignment so we
	// know which variable to bind.
	if (func.return_constraint) {
		const param_to_arg = new Map<string, BaseNode>();
		// Map `self` onto the caller's receiver path so return contracts that
		// reference self.X (e.g. `out < self.count`) resolve at the call site
		// (e.g. `cur < list.count`), giving the LHS variable a tracked bound.
		if (self_path && self_path !== "?") {
			param_to_arg.set("self", path_to_node(self_path));
		}
		for (let i = 0; i < node.params.length; i++) {
			const fp = func.params[i + self_offset];
			if (fp?.name) {
				param_to_arg.set(fp.name, node.params[i]);
			}
		}
		// `out` placeholder; the bound expressions are extracted regardless of
		// the name used for the return value.
		const substituted = substitute_constraint(func.return_constraint, "_return", param_to_arg);
		// Always resolve the return contract to concrete bound expressions on
		// the call node, so an enclosing call can verify a parameter constraint
		// against this call's result even when it isn't captured in a variable
		// (e.g. `g.at(g.edge_target(e))`).
		node.return_bounds = collect_return_bounds(substituted, status);
		node.return_contract = substituted;

		// If the contract pins the result length to a literal (e.g.
		// `Array.with(elem, 5)` → `out.length == 5`), stash it so the array
		// method-call type transform can set the result type's `.length` for
		// the build's inline `to_string` paths. (Bounds checking is handled
		// separately via exact path facts; this is purely for codegen.)
		// Arithmetic over other arrays' lengths evaluates too (`copy`:
		// `out.length == self.length`; `add`: `self.length + other.length`).
		// `self` there is the receiver expression itself, whose checked type
		// carries its length even when it has no path (`[1, 2].copy()`).
		const len_args = new Map(param_to_arg);
		if (self_target) len_args.set("self", self_target);
		const ret_len = collect_return_length(
			substitute_constraint(func.return_constraint, "_return", len_args),
			(n) =>
				(n === self_target ? literal_array_length(target_type) : undefined) ??
				literal_length_of(n, status),
		);
		if (ret_len !== undefined) node.inferred_array_length = ret_len;
		// A free call's result type carries the length here (an access call
		// stamps it in check_access_node's array-return conversion). Clone
		// first — node.type may alias the callee's shared return_type.
		if (ret_len !== undefined && node.node_type === "func_call" && node.type?.is_array) {
			if (!node.type.elem) {
				node.type = clone_type(node.type);
				node.type.length = new ValueNode(-1, ret_len, new Type("int"));
			}
		}

		const lhs_name = find_lhs_var_name(status, node);
		if (lhs_name) {
			// Re-substitute with the real LHS name so the bound is keyed to the
			// variable being assigned/declared.
			const bound = substitute_constraint(func.return_constraint, lhs_name, param_to_arg);
			bind_lhs_bound(lhs_name, bound, status);
		}
	}

	// A construction (`var h = H(Array.with(e, 2))`): each argument's return
	// contract holds for the field it initializes (`h.xs.length == 2`). A
	// written `#init` may do anything with a parameter named like a field.
	if (func.name === "#init" && !func.has_body) {
		const lhs_name = find_lhs_var_name(status, node);
		for (let i = 0; lhs_name && i < node.params.length; i++) {
			const fp = func.params[i + self_offset];
			let arg = node.params[i];
			// An argument the checker hoisted into a `_param_N` temporary:
			// the call is the temporary's initializer.
			if (arg.node_type === "value" && (arg as ValueNode).value.startsWith("_param_")) {
				const temp = status.allocations.findLast(
					(a) =>
						a.node_type === "declare" && (a as DeclarationNode).name === (arg as ValueNode).value,
				) as DeclarationNode | undefined;
				if (temp?.value) arg = temp.value;
			}
			const call =
				arg.node_type === "access"
					? ((arg as AccessNode).access as AccessFunctionCallNode)
					: (arg as FunctionCallNode);
			if (!fp?.name) continue;
			const field_path = `${lhs_name}.${fp.name}`;
			// `Range(1, n)`: the fields are what was passed, until either changes.
			if (
				arg.node_type === "value" &&
				is_int_type(fp.type.name) &&
				!fp.type.is_array &&
				!fp.type.is_nullable &&
				(int_literal(arg) !== undefined || is_plain_local(arg as ValueNode, status)) &&
				(arg as ValueNode).value !== lhs_name &&
				!status.values.some((v) => v.name === lhs_name)
			) {
				for (const op of [">=", "<="] as const) {
					const bound = new OperationNode(0, op, path_to_node(field_path), clone_node(arg));
					bind_lhs_bound(lhs_name, bound, status);
				}
			}
			if (call.return_contract) {
				const bound = substitute_constraint(
					call.return_contract,
					"_return",
					new Map([["_return", path_to_node(field_path)]]),
				);
				bind_lhs_bound(lhs_name, bound, status);
			}
			// A variable argument (including the checker's own `_param_N`
			// temporaries): its facts at this point hold for the field's
			// copy of its value.
			if (arg.node_type === "value") {
				const name = (arg as ValueNode).value;
				const decl = status.values.findLast((v) => v.name === name);
				const renamed = rename_path_bounds(decl?.path_bounds, name, field_path);
				for (const [key, entry] of renamed ?? []) {
					for (const bound of path_entry_bounds(key, entry)) {
						bind_lhs_bound(lhs_name, bound, status);
					}
				}
			}
		}
	}

	status.stack.pop();

	// Length facts: apply the callee's declared length effects
	// (`out: self.length += 1`) to the receiver and `ref` arguments; a `ref`
	// one with no declared effect may change length arbitrarily. A FREE
	// function receiving an indexed container (a List, any struct whose `at`
	// is bounded by a count field) can mutate it freely — the exact
	// fact dies for that receiver too (guard-derived bounds keep today's
	// behavior).
	// Only now, since a later argument may have changed what a constraint compares.
	for (const i of node.ref_param_indices ?? []) {
		if (!node.params[i]) continue;
		const args = new Map<string, BaseNode>();
		if (self_path && self_path !== "?") args.set("self", path_to_node(self_path));
		for (const [k, arg] of node.params.entries()) {
			const name = func.params[k + self_offset]?.name;
			if (name) args.set(name, arg);
		}
		const param = func.params[i + self_offset];
		check_ref_argument_constraints(node.params[i], param, func, args, status);
	}
	const owed = receiver_constraints(func, self_target, node.params, status);
	apply_length_effects(func, self_path, node.params, self_offset, status, node);
	check_receiver_constraints(owed, func, self_target, node.start, status);
	if (!func.params.some((p) => p.is_self_param)) {
		for (const p of node.params) {
			if (p.node_type !== "value") continue;
			const arg_type = type_from_value_node(p, status);
			const shape = enumerable_shape_of(arg_type, status);
			if (!shape) continue;
			const arg_decl = status.values.findLast((v) => v.name === (p as ValueNode).value);
			if (arg_decl) forget_known_path_value(arg_decl, `${arg_decl.name}.${shape.count_field}`);
		}
	}

	// A `string` argument to a `mv string` parameter TRANSFERS ownership
	// (the D3 mv convention, argument position — the same rule a `var b =
	// mv a` declaration always had): the callee owns the buffer and frees
	// it at its exit, so the caller's records are dropped and the donor is
	// invalidated. A donor that does not itself own heap (a literal alias,
	// a borrow) is materialized into an owned copy at the call site by the
	// backends — the name is still given up, exactly as the spelling
	// promises. (For class/trait args, mv transfers the pointer — that path
	// is unchanged.)

	// Writer-form interpolation: when the argument loop unwrapped at least
	// one numeric `.to_string()` wrap, the helper's name gains the kinds
	// suffix — the mixed helper both backends emit for exactly this mix.
	// An all-argument string interpolation keeps the unsuffixed name (the
	// system TU's pre-emitted arities 1..7 keep resolving). The kinds cover
	// the ARGUMENTS (param 0 is the pattern literal).
	if (is_interp_name(node.name)) borrow_interp_string_args(node.params, status);
	if (interp_kinds.length === node.params.length - 1 && interp_kinds.some((k) => k !== "s")) {
		node.name = build_interp_name(node.params.length - 1, interp_kinds);
		// The builds emit through the resolved FunctionNode's label
		// (`emission_label(node.resolved_function)`), and the synthesized
		// helper node was stamped before this rename — retitle it so the
		// call targets the mixed helper.
		func.name = node.name;
	}
	return true;
}

/**
 * Walk the checking stack to find the name of the variable being assigned
 * by the nearest enclosing DeclarationNode or AssignmentNode. Returns
 * undefined if the call's result isn't being captured by a named variable.
 */
/**
 * Apply a bound on the variable being assigned or declared: at once for an
 * assignment, or stashed for check_declaration_node to apply once a
 * declaration in progress has pushed the variable.
 */
function bind_lhs_bound(lhs_name: string, bound: BaseNode, status: CheckStatus) {
	if (status.values.some((v) => v.name === lhs_name)) {
		apply_bounds(bound, status);
		return;
	}
	if (!status.pending_return_bounds) status.pending_return_bounds = new Map();
	let arr = status.pending_return_bounds.get(lhs_name);
	if (!arr) {
		arr = [];
		status.pending_return_bounds.set(lhs_name, arr);
	}
	arr.push(bound);
}

/** Whether `node` is an integer variable of this function that `ref` doesn't reach. */
function is_plain_local(node: ValueNode, status: CheckStatus): boolean {
	const decl = status.values.findLast((v) => v.name === node.value);
	return (
		!!decl &&
		!decl.is_global &&
		!decl.is_ref_binding &&
		!decl.type.is_ref &&
		!decl.type.is_nullable &&
		is_int_type(decl.type.name)
	);
}

function find_lhs_var_name(status: CheckStatus, call: BaseNode): string | undefined {
	// The call must BE the value (`var x = f()`, `x = a.f()`): a call nested
	// inside it (`var h = H(Array.with(e, 2))`) returns a value that is not
	// the variable's, so its contract says nothing about the variable.
	const is_value = (value: BaseNode | undefined) =>
		value === call || (value?.node_type === "access" && (value as AccessNode).access === call);
	for (let i = status.stack.length - 1; i >= 0; i--) {
		const node = status.stack[i];
		if (node.node_type === "declare") {
			const decl = node as DeclarationNode;
			return is_value(decl.value) ? decl.name : undefined;
		}
		if (node.node_type === "assign") {
			const assign = node as import("../nodes/AssignmentNode.ts").default;
			if (assign.left_value?.node_type === "value" && is_value(assign.right_value)) {
				return (assign.left_value as ValueNode).value;
			}
			return undefined;
		}
		// Don't walk past a function boundary — the LHS belongs to a
		// different function context.
		if (node.node_type === "func") return undefined;
	}
	return undefined;
}

/**
 * Whether a method-call receiver is const, for deep-const purposes. Two paths:
 *
 *  (a) The receiver expression already has `is_const_ref` on its type — this
 *      covers chained calls like `const_list.at(0).foo()`, where `.at(0)`
 *      already stamped the flag on its result.
 *
 *  (b) The root binding is a `const` local (incl. the `view`→`const`
 *      normalization) — the direct case like `const_list.at(0)`. A `var`
 *      binding is mutable, and a `mv` binding owns mutable storage (mv is
 *      about ownership transfer, not immutability), so neither propagates
 *      const_ref. A `ref`-typed binding is a mutable borrow, exempted by
 *      `!type.is_ref`. `self` is exempt: bare-`self` calls are handled by the
 *      existing immutable-self field-write check, not by deep-const.
 */
function receiver_is_const(
	target_type: Type | undefined,
	self_value: string | undefined,
	status: CheckStatus,
): boolean {
	if (target_type?.is_const_ref) return true;
	if (!self_value || self_value === "self" || self_value === "?") return false;
	const binding = status.values.findLast((v) => v.name === self_value);
	return !!binding && binding.declaration === "const" && !binding.type.is_ref;
}

/**
 * Regex entry points whose FIRST parameter is the pattern. When that argument
 * is a static string literal, flag engine escapes outside the known set as
 * probable typos (see regex_pattern_lint.ts) — a dynamic runtime pattern
 * can't be validated this way.
 */
const REGEX_PATTERN_ENTRY_POINTS = new Set([
	"compile",
	"compile_ci",
	"test",
	"match",
	"count",
	"find",
	"replace_all",
	"captures",
	"test_ci",
	"match_ci",
	"find_ci",
	"captures_ci",
	"count_ci",
	"replace_all_ci",
]);

/**
 * Lint a static string-literal pattern passed to a Regex entry point. Only
 * the library's own `Regex` struct qualifies (a user struct of the same name
 * with a same-named method is left alone), and only when the first argument
 * is a literal — anything else is a runtime value.
 */
/**
 * Deprecated System methods: a call from user code warns with what to use
 * instead (library bodies may still call them).
 */
const DEPRECATED_METHODS = new Map<string, string>([
	[
		"Task.result_uint64",
		"'result_uint64' is deprecated — use 'result()', which returns the task's own type",
	],
]);

function lint_deprecated_call(
	node: FunctionCallNode | AccessFunctionCallNode,
	func: FunctionNode,
	status: CheckStatus,
): void {
	if (!func.is_library || is_inside_core_method(status)) return;
	if (![...DEPRECATED_METHODS.keys()].some((k) => k.endsWith(`.${func.name}`))) return;
	// User call sites are checked before the struct gather stamps
	// `func.scope` (see is_library_regex_func), so fall back to the struct
	// whose methods hold the callee. A generic struct's methods live on its
	// monos (`Task_uint64`): match the template name.
	const scope =
		(func.scope as StructNode | undefined) ??
		status.structs.find((s) => s.is_library && s.functions.includes(func));
	if (scope?.node_type !== "struct") return;
	const message = DEPRECATED_METHODS.get(
		`${scope.generic_name ?? scope.source_name ?? scope.name}.${func.name}`,
	);
	if (!message) return;
	if (!status.warnings) status.warnings = [];
	status.warnings.push({
		code: "deprecated_method",
		message,
		start: node.start,
		line: 0,
		column: 0,
	});
}

function lint_regex_entry_pattern(
	node: FunctionCallNode | AccessFunctionCallNode,
	func: FunctionNode,
	status: CheckStatus,
): void {
	if (!REGEX_PATTERN_ENTRY_POINTS.has(func.name)) return;
	if (!is_library_regex_func(func, status)) return;
	const pattern = node.params[0];
	if (!pattern || pattern.node_type !== "value") return;
	const raw = (pattern as ValueNode).value;
	if (!raw.startsWith('"')) return;
	if (!status.warnings) status.warnings = [];
	for (const message of lint_regex_pattern(raw)) {
		status.warnings.push({
			code: "regex_pattern_lint",
			message,
			start: pattern.start,
			line: 0,
			column: 0,
		});
	}
}

/**
 * Whether `func` is a method of the library's `Regex` struct. Two paths: the
 * method's enclosing struct is stamped on it for calls checked after the
 * struct gather (library bodies, later files), and for user call sites —
 * which are checked BEFORE the gather stamps `func.scope` — the callee is
 * matched against the gathered library struct's own methods.
 */
function is_library_regex_func(func: FunctionNode, status: CheckStatus): boolean {
	const scope = func.scope as StructNode | undefined;
	if (scope && scope.node_type === "struct" && scope.is_library && scope.name === "Regex") {
		return true;
	}
	const regex_struct = structs_named(status.structs, "Regex").find((s) => s.is_library);
	return !!regex_struct && regex_struct.functions.includes(func);
}

/**
 * A fixed-size array field read (`h.ps`, `a.b.xs`) passed to a fixed-size
 * array parameter. It is a place like a local array — the backends pass its
 * element pointer directly — so it is not hoisted into a `_param_N` temp:
 * the temp took the element type in C (`struct P _param_4 = h.ps`, a compile
 * error) and an uninitialized data label on aarch64.
 */
function fixed_array_field_arg(
	param: BaseNode,
	param_type: Type | undefined,
	status: CheckStatus,
): boolean {
	if (!param_type?.is_array || param_type.storage_kind !== "stack_array") return false;
	if (param_type.elem || param_type.is_view) return false;
	if (param.node_type !== "access") return false;
	let node: BaseNode = param;
	while (node.node_type === "access") {
		const access = node as AccessNode;
		if (access.access.node_type !== "access_field") return false;
		node = access.target;
	}
	if (node.node_type !== "value") return false;
	const t = type_from_value_node(param, status);
	// Stored inline (the layout's test): an unsized `T[]` field is a pointer.
	return (
		!!t &&
		is_fixed_array(t) &&
		t.storage_kind === "stack_array" &&
		!t.is_view &&
		!t.is_nullable_array
	);
}

/** Whether `arg` is a value of a `mv enum` with payloads (it owns them). */
function arg_is_owning_enum(arg: BaseNode, status: CheckStatus): boolean {
	const type = type_from_value_node(arg, status);
	if (!type.name || type.is_array || type.is_nullable || type.is_ref) return false;
	return status.enums.some((e) => e.name === type.name && e.is_owning && e.has_associated_data);
}

/** The facts of one path entry as bound expressions (`key >= 2`, `key < n`). */
function path_entry_bounds(key: string, entry: import("./StackValue.ts").PathBounds): BaseNode[] {
	const out: BaseNode[] = [];
	const add = (op: OperationNode["op"], e: string | number) =>
		out.push(new OperationNode(0, op, path_to_node(key), string_to_node(String(e))));
	const lo = entry.range_lower;
	const hi = entry.range_upper;
	if (lo !== undefined && hi === lo + 1) {
		add("==", lo);
	} else {
		if (lo !== undefined) add(">=", lo);
		if (hi !== undefined) add("<", hi);
	}
	for (const e of entry.lower ?? []) add(">", e);
	for (const e of entry.lower_inclusive ?? []) add(">=", e);
	for (const e of entry.upper ?? []) add("<", e);
	for (const e of entry.upper_inclusive ?? []) add("<=", e);
	return out;
}

/** A `mv Array<T>` parameter: the callee takes the heap buffer and frees it. */
function param_is_mv_array(type: Type): boolean {
	return (
		type.storage_kind === "heap_array" &&
		!type.is_ref &&
		!type.is_view &&
		!type.elem &&
		!type.is_nullable_array
	);
}

/** A named local holding its own heap array (not a fixed-size array, which
 *  the call copies, nor a compiler temp, which is dying anyway). */
function arg_is_owned_heap_array(arg: ValueNode, status: CheckStatus): boolean {
	if (typeof arg.value !== "string" || arg.value.startsWith("_")) return false;
	const binding = status.values.findLast((v) => v.name === arg.value);
	const type = binding?.type;
	return (
		!!type &&
		type.storage_kind === "heap_array" &&
		!type.is_ref &&
		!type.is_view &&
		!type.elem &&
		!type.is_nullable_array
	);
}

/**
 * Whether a heap `Array<T>` argument temp bound to `func_param` can keep its
 * buffer in the caller's frame: the parameter borrows it (not `mv`, which
 * hands the buffer to the callee, and not `ref`, through which the callee
 * could replace it), the array is flat with scalar or string elements, and
 * its compile-time length keeps it within STACK_ARRAY_MAX_BYTES.
 */
export function stack_array_arg(func_param: ParameterNode | undefined, param_type: Type): boolean {
	if (!func_param || func_param.is_moved || func_param.is_ref || func_param.type?.is_ref)
		return false;
	return stack_array_buffer_eligible(param_type);
}

/**
 * An `AsyncScoped` value (a started `Task`, or a closure capturing one) can't
 * be moved into a container that outlives the `async` block it belongs to:
 * `outer.push(t)` or `stash(ref outer, mv t)` inside the block keeps the task
 * past the join that waits for it, the same escape as `outer = t`. The
 * container is a `ref self` receiver, or a `ref` argument, whose root variable
 * is declared outside the innermost `async` block (a parameter counts) and
 * whose type can hold the value: `wait_on(ref count, mv t)` with an `int` count
 * is fine. The signature alone decides, so an edit to the callee's body can't
 * break its callers; one that only reads the container takes it without `ref`.
 * Library code is trusted (the combinators keep their inputs).
 */
function enforce_async_scoped_receiver(
	node: FunctionCallNode | AccessFunctionCallNode,
	func: FunctionNode,
	self_offset: number,
	self_target: BaseNode | undefined,
	status: CheckStatus,
) {
	if (!status.nursery_scope_depths?.length || status.current_function?.is_library) return;
	// The containers this call can store into (`param`: the callee's name for
	// one passed as an argument).
	const containers: { name: string; type: Type | undefined; param?: string }[] = [];
	const receiver = root_name(self_target);
	if (self_target && declared_outside_block(receiver, status)) {
		const self_param = func.params.find((p) => p.is_self_param);
		if (!self_param || self_param.is_ref || self_param.type.is_ref) {
			containers.push({ name: receiver!, type: type_from_value_node(self_target, status) });
		}
	}
	for (const [i, arg] of node.params.entries()) {
		const func_param = func.params[i + self_offset];
		if (!func_param?.type.is_ref || func_param.is_self_param) continue;
		const name = root_name(arg);
		if (declared_outside_block(name, status)) {
			containers.push({ name: name!, type: func_param.type, param: func_param.name });
		}
	}
	const into = containers.find((c) => can_hold_async_scoped(c.type, status));
	if (!into) return;
	const hint = into.param
		? ` (if '${func.name}' only reads '${into.param}', declare it without 'ref')`
		: "";
	for (const [i, arg] of node.params.entries()) {
		const func_param = func.params[i + self_offset];
		if (!func_param?.is_moved || !holds_async_scoped(arg, status)) continue;
		add_error(
			status,
			"outlives_async_block",
			`'${into.name}' outlives the 'async' block this task belongs to — the block waits for its tasks; keep the task in a value declared inside the block${hint}`,
			arg.start,
		);
	}
}

/** Whether the variable or field a `ref T?` argument names is declared `T?`
 *  (whatever it's known to hold here). */
function place_holds_null(arg: BaseNode, status: CheckStatus): boolean {
	if (arg.node_type === "value") {
		const name = (arg as ValueNode).value;
		const value = status.values.findLast((v) => v.name === name);
		return !value || !!value.type.is_nullable;
	}
	if (arg.node_type !== "access") return true;
	const access = arg as AccessNode;
	if (access.access.node_type !== "access_field") return true;
	const field_name = (access.access as AccessFieldNode).name;
	const owner = mono_type_name(type_from_value_node(access.target, status));
	const field = structs_named(status.structs, owner)
		.at(-1)
		?.fields.find((f) => f.name === field_name);
	return !field || !!field.type.is_nullable;
}

/**
 * The packed arguments of a variadic call are borrowed (but for a `mv` pack's), so a string built in
 * one (`log.info("up", ["port", "\{port}"])`) has no owner: hold it in a
 * `_param_N` temp, as an ordinary string argument is, that frees it.
 */
function hoist_variadic_values(
	pack: ArrayValuesNode,
	is_moved: boolean | undefined,
	status: CheckStatus,
): void {
	const hoist = (values: BaseNode[], i: number): void => {
		const value = values[i];
		if (value.node_type === "value") return;
		const type = type_from_value_node(value, status);
		if (!type?.name || type.is_view || type.is_array) return;
		// So has a struct that a branch makes, or a call in a borrowed pack.
		const is_made =
			value.node_type === "if" ||
			value.node_type === "match" ||
			value.node_type === "switch" ||
			(!is_moved && value.node_type === "func_call" && !type.is_ref);
		const is_struct =
			is_made &&
			structs_named(status.structs, mono_type_name(type)).some(
				(s) => !s.is_simple_type && !s.is_class,
			);
		if (is_moved ? !is_struct : type.name !== "string" && !is_struct) return;
		const name = `_param_${status.var_name_counter.value++}`;
		const temp = new DeclarationNode(value.start, "private", "const", name, type, value);
		if (borrows_coalesce(value, status)) temp.transferred_to_outer = true;
		const at = status.allocations.length;
		status.allocations.push(temp);
		const held = new ValueNode(value.start, name, type);
		// A `mv` pack's callee frees what it is given.
		if (is_moved) held.is_moved = true;
		values[i] = held;
		keep_values_first(values, i, at, status);
	};
	for (let i = 0; i < pack.values.length; i++) {
		const at = status.allocations.length;
		const element = pack.values[i] as FunctionCallNode;
		if (element.node_type === "func_call" && element.name.startsWith("_Tuple_")) {
			for (let k = 0; k < element.params.length; k++) hoist(element.params, k);
			keep_values_first(pack.values, i, at, status);
		} else {
			hoist(pack.values, i);
		}
	}
}

/**
 * What the entry for an argument is called while a constraint is checked. The
 * entry says which caller values it stands for by name, so it can't have the
 * parameter's own name: in `f(b, a)`, called with parameters `a` and `b`, a fact
 * about the caller's `a` would be read off the argument for `a`.
 */
const ARGUMENT_PREFIX = "__arg_";
function argument_name(param_name: string): string {
	return ARGUMENT_PREFIX + param_name;
}

/** An argument already checked, for the constraints that later ones may undo. */
interface GivenArgument {
	/** Its entry in the call's `constraint_args`. */
	at: number;
	arg: BaseNode;
	type: Type;
	/** The callee gets the value as it is now, not a place that can change. */
	is_copy: boolean;
}

/** A constraint that held once its own argument had been checked. */
interface ProvenConstraint {
	param: ParameterNode;
	constraint: BaseNode;
	arg?: BaseNode;
}

/** Names a receiver nothing is known about any more. */
const SAVED_RECEIVER = "__saved_self";

/** The receiver a call's constraints read as `self`. */
interface ConstraintReceiver {
	/** Its path at the call (`f.ships`), a string literal, or "?" for a value
	 *  that has no name. */
	id?: string;
	type?: Type;
	start: number;
}

/**
 * `constraint` with the caller's own expressions for the parameters it names, or
 * undefined if one has none (it changed since, or was a value with no name).
 */
function in_callers_words(
	constraint: BaseNode,
	args: StackValue[],
	arg_nodes: Map<string, BaseNode>,
	self_id: string | undefined,
): BaseNode | undefined {
	const names = new Map<string, BaseNode>();
	for (const { name } of args) {
		const node = arg_nodes.get(name);
		if (node) names.set(name.slice(ARGUMENT_PREFIX.length), node);
	}
	if (self_id && self_id !== SAVED_RECEIVER && /^[A-Za-z_]\w*(\.\w+)*$/.test(self_id)) {
		names.set("self", string_to_node(self_id));
	}
	const is_known = (node: BaseNode): boolean =>
		node.node_type === "value" && /^[A-Za-z_]/.test((node as ValueNode).value)
			? names.has((node as ValueNode).value)
			: child_nodes(node).every(is_known);
	return is_known(constraint) ? substitute_constraint(constraint, "out", names) : undefined;
}

/**
 * Report the constraint of `func_param` unless the call proves it. `args` holds
 * the facts of the arguments so far, `arg_nodes` the arguments. `arg` is undefined
 * for a constraint on `self` itself. True if it is proved.
 */
function check_argument_constraint(
	func_param: ParameterNode,
	constraint: BaseNode,
	arg: BaseNode | undefined,
	args: StackValue[],
	arg_nodes: Map<string, BaseNode>,
	receiver: ConstraintReceiver,
	status: CheckStatus,
): boolean {
	// A null has nothing to satisfy: the constraint is about the value.
	if (arg?.node_type === "value" && (arg as ValueNode).value === "null") return true;
	const arg_start = arg?.start ?? receiver.start;
	const saved_values_length = status.values.length;
	const names = new Map<string, BaseNode>();
	for (const facts of args) {
		status.values.push({ ...facts });
		names.set(
			facts.name.slice(ARGUMENT_PREFIX.length),
			new ValueNode(arg_start, facts.name, facts.type),
		);
	}
	// Push self so constraints can reference self.length
	const self_id = receiver.id;
	const self_type = receiver.type;
	if (self_id && self_id !== "?" && self_type) {
		// self_path is the full access path (e.g. "self.items" for
		// `self.items.load_int(...)`), so self.cap resolves correctly
		// to "self.items.cap" when matching against flow bounds.
		// Inherit the resolved base's flow bounds: the synthetic self
		// otherwise SHADOWS the real declaration (findLast hits this
		// entry first), hiding guard facts recorded on it — e.g. a
		// method-body `if self.text.length >= 2` fact consulted as
		// `self.length` at a `self.text.slice(0, 2)` call site.
		const self_path_or_value = self_id;
		const self_base = status.values.findLast((v) => v.name === self_path_or_value.split(".")[0]);
		// A string-literal receiver (`"abc".slice(1, 2)`) has no
		// variable to inherit facts from, but its compile-time byte
		// length is exactly what `self.length` constraints need.
		const literal_known_length = self_path_or_value.startsWith('"')
			? string_literal_length(self_path_or_value)
			: undefined;
		// A field-path receiver (`f.ships`): the base's path facts are
		// keyed by the caller-side path (`f.ships.length` — recorded by
		// `if f.ships.length > 1` guards and narrowed by the modeled
		// mutators). The substituted constraint asks for `self.length`,
		// so the synthetic self must see those facts under its OWN path
		// — otherwise `f.ships.at(0)` can never discharge its contract.
		// A bare receiver's facts (`xs.length`) are renamed the same way.
		let synthetic_path_bounds = rename_path_bounds(
			self_base?.path_bounds,
			self_path_or_value,
			"self",
		);
		if (literal_known_length !== undefined) {
			synthetic_path_bounds = new Map(synthetic_path_bounds ?? []);
			synthetic_path_bounds.set("self.length", {
				range_lower: literal_known_length,
				range_upper: literal_known_length + 1,
			});
		}
		status.values.push({
			declaration: "const",
			name: "self",
			type: self_type,
			is_set: true,
			alias_of: self_path_or_value,
			range_lower: self_base?.range_lower,
			range_upper: self_base?.range_upper,
			upper_bound_exprs: self_base?.upper_bound_exprs?.slice(),
			lower_bound_exprs: self_base?.lower_bound_exprs?.slice(),
			upper_bound_inclusive_exprs: self_base?.upper_bound_inclusive_exprs?.slice(),
			lower_bound_inclusive_exprs: self_base?.lower_bound_inclusive_exprs?.slice(),
			upper_bound_expr: self_base?.upper_bound_expr,
			lower_bound_expr: self_base?.lower_bound_expr,
			path_bounds: synthetic_path_bounds,
		});
		if (/^[A-Za-z_]\w*(\.\w+)*$/.test(self_id)) {
			const node = string_to_node(self_id);
			arg_nodes = new Map(arg_nodes).set("self", node);
			// What a string was declared to hold: `w.name.at(0)` for a `name` with a length.
			if (self_type.name === "string") {
				add_declared_facts(status.values.at(-1)!, node, {}, status);
			}
		}
	}
	const renamed = substitute_constraint(constraint, "out", names);
	// The arguments are the caller's: look their fields up without the names above.
	const named = status.values.splice(saved_values_length);
	const fields = [...arg_nodes].flatMap(([name, node]) => {
		const entry = named.findLast((v) => v.name === name);
		return entry ? field_facts(renamed, node, entry, status) : [];
	});
	status.values.push(...named, ...fields);

	let satisfied = evaluate_const_condition(renamed, status);
	const unproved =
		satisfied === true
			? []
			: terms_of(constraint).filter(
					(term) =>
						evaluate_const_condition(substitute_constraint(term, "out", names), status) !== true,
				);
	status.values.length = saved_values_length;
	if (satisfied === undefined || satisfied === "unsafe") {
		const actual = in_callers_words(constraint, args, arg_nodes, self_id);
		const read = actual && read_constructed(actual, status);
		if (read && proves_linearly(read, status)) satisfied = true;
		else if (read && read !== actual) satisfied = evaluate_const_condition(read, status);
	}

	const constraint_source = expression_to_source(constraint);
	const suffix = constraint_source ? `\n  ${constraint_source}` : "";
	const note = (): string => {
		const terms = unproved.map((term) => {
			const actual = in_callers_words(term, args, arg_nodes, self_id);
			return actual && read_constructed(actual, status);
		});
		return proof_note(
			terms.filter((term) => !term || !proves_linearly(term, status)),
			constraint,
			status,
		);
	};

	if (satisfied === false) {
		add_error(
			status,
			"parameter_constraint_not_satisfied",
			`Parameter constraint not satisfied: ${func_param.name}${suffix}${note()}`,
			arg_start,
		);
	} else if (satisfied === undefined) {
		// Constraint can't be verified at compile time (e.g. runtime variable index).
		// For ARRAY, STRING, and BUFFER index access, an unverifiable index is a
		// real out-of-bounds risk — the backends emit UNCHECKED strided loads
		// (`load_int`/`store_int`/`load`/`store`) — so we REQUIRE the caller
		// to prove the bound (e.g. a `while i < buf.cap` loop or `if i < buf.cap`
		// guard). `Buffer.cap` is a normal pub property, so the programmer can
		// hoist the guard outside the loop when the bound is loop-invariant.
		// Other unverifiable constraints (e.g. on a List/LinkedList/Graph `.at`
		// accessor whose bound references `self.count`) also error unless the
		// call is inside a trusted core library method. This includes calls
		// to `internal` primitives from non-library code — the carve-out is
		// keyed on the ENCLOSING function's trust only.
		const inside_core = is_inside_core_method(status);
		if (!inside_core) {
			add_error(
				status,
				"parameter_constraint_not_verified",
				`Parameter constraint cannot be verified: ${func_param.name}${suffix}${(arg && overflow_note(arg, status)) || note()}`,
				arg_start,
			);
		}
	} else if (satisfied === "unsafe") {
		// The index is bounded by an INCLUSIVE upper bound that coincides
		// with the constraint's upper limit (e.g. `while i <= arr.length`
		// guarding `arr.at(i)`). That bound does NOT guarantee `i < length`,
		// so the access can read/write one element past the end. This is a
		// provable off-by-one, so reject it for every type (core or not).
		add_error(
			status,
			"parameter_constraint_not_satisfied",
			`Parameter constraint not satisfied: ${func_param.name}${suffix}${note()}`,
			arg_start,
		);
	}
	return satisfied === true;
}
