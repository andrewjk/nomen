import add_error from "../add_error.ts";
import { is_branch_expression } from "../build_common/branching_join.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import string_literal_length from "../build_common/string_literal_length.ts";
import { call_returns_borrow } from "../build_common/string_return_analysis.ts";
import { collect_expression_branch_values } from "../build_common/string_return_analysis.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { get_built_in_type, is_int_type, is_scalar_type } from "../built_in_types.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import type ParameterNode from "../nodes/ParameterNode.ts";
import { demand_body } from "../nodes/set_resolved_function.ts";
import type StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { instantiate_generic_type } from "./check_function_call_node.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import type StackValue from "./StackValue.ts";
import {
	check_initial_constraint,
	check_swapped_in,
	watch_initial_arms,
} from "./utils/assigned_constraint.ts";
import { deepest, edge_fields } from "./utils/borrow_edges.ts";
import { is_box_type } from "./utils/box.ts";
import { borrowed_edges, lent_string_sources, value_borrow_depth } from "./utils/call_borrows.ts";
import { borrows_closure, move_closure_source, value_owns_closure } from "./utils/captures.ts";
import { case_base_conversion_direction } from "./utils/case_enum.ts";
import check_func_argument_signature from "./utils/check_func_argument_signature.ts";
import check_merged_missing_return from "./utils/check_merged_missing_return.ts";
import check_type_and_value_match from "./utils/check_type_and_value_match.ts";
import check_type_exists from "./utils/check_type_exists.ts";
import { prepare_global_store } from "./utils/computed_globals.ts";
import { declared_terms } from "./utils/declared_facts.ts";
import { trait_decl_concrete_struct } from "./utils/devirtualize.ts";
import { copy_early_exit_operand, mark_early_exit_transfer } from "./utils/early_exit_operand.ts";
import {
	element_read_needs_copy,
	element_read_owner_error,
	is_array_element_borrow,
} from "./utils/element_read_copy.ts";
import {
	apply_bounds,
	apply_return_bounds_to_var,
	call_return_bounds,
	track_assignment_bounds,
	invalidate_token_facts,
	record_fresh_list_length,
} from "./utils/flow_bounds.ts";
import fold_int_constant, { coercion_value } from "./utils/fold_int_constant.ts";
import { functions_named } from "./utils/functions_named.ts";
import { ungroup } from "./utils/hoist_array_temp.ts";
import in_function from "./utils/in_function.ts";
import is_place from "./utils/is_place.ts";
import { lift_literal_arms } from "./utils/lift_literals.ts";
import { const_literal } from "./utils/literal_const.ts";
import { lock_root_of } from "./utils/lock_borrow.ts";
import materialize_type from "./utils/materialize_type.ts";
import { value_may_be_null } from "./utils/may_be_null.ts";
import { move_variable } from "./utils/moved_variables.ts";
import { report_must_end_holder } from "./utils/must_end.ts";
import { mv_type_error } from "./utils/mv_rule.ts";
import null_chain_field_copy_error from "./utils/null_chain_field_copy.ts";
import {
	borrowed_param_transfer_error,
	deref_value_struct,
	enclosing_function_param,
	is_class_type,
	is_owning_struct_type,
	is_owning_struct_type_requiring_move,
	is_value_struct,
} from "./utils/ownership.ts";
import { check_partial_move } from "./utils/partial_moves.ts";
import { read_only_root, reject_read_only_change } from "./utils/read_only.ts";
import { reject_swapped_field } from "./utils/readonly_path.ts";
import reassigned_with_other_length, { is_whole_assigned } from "./utils/reassigned_array.ts";
import reject_pointer_type from "./utils/reject_pointer_type.ts";
import { enforce_root_not_frozen } from "./utils/spawn_region.ts";
import { note_static_array_candidate } from "./utils/static_array_literals.ts";
import { reject_borrowed_string_move } from "./utils/take_owned.ts";
import {
	boxable_branch_trait_name,
	boxing_owns_error,
	is_trait_type,
	is_value_struct_conformer,
} from "./utils/trait_slot.ts";
import { clone_type } from "./utils/tuple_struct.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import type_name from "./utils/type_name.ts";
import { check_unset_array } from "./utils/unset_values.ts";
import value_from_value_node from "./utils/value_from_value_node.ts";
import {
	held_view_fields,
	held_views,
	set_stale_views,
	type_can_carry_view_borrow,
} from "./utils/view_fields.ts";

/**
 * Record the may-be-null state of a freshly-declared struct's nullable
 * (non-scalar) fields, from a constructor initializer. `var o = Outer(null)`
 * marks `o.inner` may-be-null; `var w = Wrapper(Config("a"))` clears it. The
 * path keys match `expr_to_string`'s (`o.inner`), which is what the
 * nullable-base member-access check consults. Only fires for a real ctor call
 * (name matches the struct), not a function returning the struct.
 */
function track_ctor_null_paths(decl: DeclarationNode, status: CheckStatus) {
	if (decl.value?.node_type !== "func_call") return;
	const call = decl.value as FunctionCallNode;
	const struct = status.structs.findLast(
		(s) => s.name === decl.type.name || s.source_name === decl.type.name,
	);
	if (!struct || struct.is_class || struct.is_simple_type) return;
	if (call.name !== struct.name && call.name !== struct.source_name) return;
	const init = struct.functions.find((f) => f.name === "#init");
	if (!init) return;
	for (const field of struct.fields) {
		if (!field.type.is_nullable || is_nullable_scalar_type(field.type, status)) continue;
		const param_idx = init.params.findIndex((p) => p.name === field.name);
		const value_node =
			param_idx >= 0 && call.params[param_idx] ? call.params[param_idx] : field.value;
		const is_null = value_node?.node_type === "value" && (value_node as ValueNode).value === "null";
		const path = `${decl.name}.${field.name}`;
		if (!status.null_paths) status.null_paths = new Set();
		if (is_null) status.null_paths.add(path);
		else status.null_paths.delete(path);
	}
}

/**
 * A declaration-lambda (`var func (int, out int) quad = (y) => y * 4`) is
 * named after its binding and hoisted to file scope by both backends, like a
 * nested `func`. Inside a function body that bare name would collide with a
 * same-named declaration-lambda in another function (the aarch64 assembler
 * rejected the duplicate symbol; the C compiler a redefinition), so it gets a
 * `label_name` of `<parent>_<name>`, uniquified against every function
 * emission name, the way assign_function_label labels nested functions.
 */
function label_declaration_lambda(decl: DeclarationNode, status: CheckStatus): void {
	if (decl.value?.node_type !== "func") return;
	const lambda = decl.value as FunctionNode;
	const parent = status.current_function;
	const taken = status.function_emission_names;
	if (!parent || !taken || lambda.label_name || lambda.name !== decl.name) return;
	const base = `${parent.label_name ?? parent.name}_${lambda.name}`;
	let label = base;
	let suffix = 2;
	while (taken.has(label)) label = `${base}_${suffix++}`;
	lambda.label_name = label;
	taken.add(label);
}

/**
 * An inferred plain binding of a `ref` scalar or value struct (`var i = pos`
 * over `ref int pos`, `var c = p` over `ref P p`) is a copy of the value,
 * exactly like the annotated `var int i = pos`: the inferred type must not
 * inherit the source's `ref`, or the binding becomes an alias (and on
 * aarch64 holds the pointer as its value). An owning struct's copy is then
 * rejected like any other bare copy ("use .copy() or mv").
 */
function drop_inferred_value_ref(
	decl: DeclarationNode,
	is_ref_keyword: boolean,
	status: CheckStatus,
): void {
	if (is_ref_keyword || !decl.type.is_ref || decl.type.is_array) return;
	if (!is_scalar_type(decl.type.name) && !is_value_struct(decl.type, status)) return;
	decl.type = clone_type(decl.type);
	decl.type.is_ref = false;
}

export default function check_declaration_node(decl: DeclarationNode, status: CheckStatus) {
	const errors = status.errors.length;
	const store_global = prepare_global_store(decl, status);
	const result = check_declaration_node_inner(decl, status);
	if (status.errors.length === errors) store_global?.();
	// An arrow lambda's result (`const f = (int x) => x * 2`) is known only now.
	if (decl.value?.node_type === "func" && !decl.func_params && decl.type.name !== "func") {
		const lambda = decl.value as FunctionNode;
		decl.func_params = lambda.params;
		decl.func_return_type = lambda.return_type;
		decl.type = new Type("func");
	}
	// Fields report from check_struct_node; this covers locals.
	if (status.stack.at(-1)?.node_type !== "struct" && !decl.is_ref_binding) {
		report_must_end_holder(decl.type, status, decl.start);
	}
	return result;
}

function check_declaration_node_inner(decl: DeclarationNode, status: CheckStatus) {
	if (decl.value) {
		decl.value = copy_early_exit_operand(decl.value, status);
		mark_early_exit_transfer(decl.value, status);
	}
	// A bare `_` binding is the deliberate-discard convention (`var _ = f()`,
	// notably for checked enums). Several may appear in one scope, so give each
	// a unique internal name: the C backend would otherwise emit duplicate
	// `_` locals and the aarch64 backend would key both slots under one
	// stack_offsets entry. The `_` prefix keeps the unused-value warning
	// suppressed and reads as a discard in any dumped AST.
	if (decl.name === "_") {
		decl.name = `_disc_${status.var_name_counter.value++}`;
	}
	label_declaration_lambda(decl, status);
	// Lockdown: `ptr T` locals/fields are System-library-only (the type must
	// be explicit; an inferred binding can never name a pointer type because
	// no legal user expression produces one). A struct FIELD's scope is its
	// struct, so a library struct may declare pointer fields; user structs
	// (and locals outside unsafe contexts) are rejected.
	const scope_is_library = !!(decl.scope as { is_library?: boolean } | undefined)?.is_library;
	if (!scope_is_library) {
		reject_pointer_type(decl.type, status, decl.start);
	}
	// `view hi = expr` is sugar for a const view binding. Normalize the
	// keyword to `const` so every downstream site (StackValue, both backends,
	// the var-never-changed warning) treats it as an immutable binding. View
	// semantics are driven entirely by `type.is_view`, which is unaffected.
	const is_view_keyword = decl.declaration === "view";
	// `ref Box q = p` (STRUCT_PLAN_3 Phase A) is an object alias, spelled. The
	// keyword is preserved on the node; `declaration` is normalized to `const`
	// below (a ref binding is not reassignable) and the alias semantics ride on
	// `class_alias_of`, exactly like the historical silent `var Box q = p`.
	const is_local = !["struct", "trait", "enum"].includes(
		(decl.scope as BaseNode | undefined)?.node_type ?? "",
	);
	if (decl.type.is_ref && decl.value && is_local) check_spelled_ref(decl, status);
	const is_ref_keyword = decl.declaration === "ref" || !!decl.is_ref_binding;
	// Narrowed, view-free declaration kind for the StackValue and backends.
	// A `view` binding is normalized to `const` (immutable slice). A `ref`
	// binding keeps `var` storage (the tested object-alias codegen path) but
	// carries `is_ref_binding`, which blocks reassignment/mv and gates
	// mutation through the alias.
	const declaration: "const" | "var" | "mv" =
		decl.declaration === "view" ? "const" : decl.declaration === "ref" ? "var" : decl.declaration;
	decl.declaration = declaration;
	// Whether the user wrote a `view` type modifier (`var view T v = ...`).
	// Captured before inference overwrites decl.type.
	const declared_type_is_view = !!decl.type.is_view;
	// `view <Type> name = expr` is a const view binding with an explicit
	// element type — the `view` keyword makes the declared type a view (so
	// `view string hi` is `view string`). `decl.type_start` is set only when
	// the user wrote a type token, so it distinguishes an explicit type from an
	// inferred binding, whose `decl.type` is later filled in from the value.
	// Inferred bindings (`view hi = ...`) pick up `is_view` from the value's
	// type instead. This must run before the view-enforcement rules below so
	// rule 1 doesn't reject a legitimate explicit-typed view binding.
	if (is_view_keyword && decl.type_start !== undefined) {
		decl.type.is_view = true;
	}

	// An inferred binding of a named function (`const f = one`) takes the
	// function's signature, exactly as the annotated `func (out int) f = one`
	// spells it, so both shapes run the func-binding path below (calls
	// through it, reassignment, closure-descriptor materialization). A
	// func-typed LOCAL keeps the ordinary path: it is read, not materialized.
	if (
		!decl.type.name &&
		!decl.func_params &&
		decl.value?.node_type === "value" &&
		!is_view_keyword &&
		!is_ref_keyword
	) {
		const name = (decl.value as ValueNode).value;
		const fn = status.values.some((v) => v.name === name)
			? undefined
			: functions_named(status, name).at(-1);
		if (fn) {
			const params = fn.params.filter((p) => !p.is_self_param);
			decl.type = new Type("func");
			decl.type.func_params = params;
			decl.type.func_return_type = fn.return_type;
			decl.func_params = params;
			decl.func_return_type = fn.return_type;
		}
	}

	// An inferred binding of another func-typed LOCAL (`var k = g`) or of a
	// call returning one (`var g = make_adder(1)`) is a func binding too:
	// it owns, moves and frees its closure like the annotated spelling.
	if (!decl.type.name && !decl.func_params && decl.value && !is_view_keyword && !is_ref_keyword) {
		let source: { func_params?: ParameterNode[]; func_return_type?: Type } | undefined;
		if (decl.value.node_type === "value") {
			const sv = status.values.findLast((v) => v.name === (decl.value as ValueNode).value);
			if (sv?.func_params) {
				source = {
					func_params: sv.func_params as ParameterNode[],
					func_return_type: sv.func_return_type,
				};
			}
		} else if (decl.value.node_type === "func") {
			// A self-typed lambda (`const h = (int x, out int) => x * 2`):
			// every parameter typed and the return declared, so it carries
			// the whole signature the annotated spelling would. (An arrow
			// whose return is inferred from its body has none yet.)
			const lambda = decl.value as FunctionNode;
			if (
				lambda.return_type?.name &&
				!lambda.type_params?.length &&
				lambda.params.every((p) => !!p.type.name)
			) {
				source = { func_params: lambda.params, func_return_type: lambda.return_type };
			}
		} else if (decl.value.node_type === "func_call") {
			const fn = functions_named(status, (decl.value as FunctionCallNode).name).at(-1);
			const ret = fn?.return_type;
			if (ret?.name === "func" && ret.func_params && !ret.is_nullable && !fn?.type_params?.length) {
				source = { func_params: ret.func_params, func_return_type: ret.func_return_type };
			}
		}
		if (source) {
			// The type stays unwritten, as in the `var func (...) g = ...`
			// spelling: the binding's signature is all it carries.
			decl.func_params = source.func_params;
			decl.func_return_type = source.func_return_type;
		}
	}

	if (decl.func_params) {
		if (is_view_keyword) {
			add_error(
				status,
				"view_function_binding",
				`'view' cannot declare a function-typed binding`,
				decl.start,
			);
		}
		if (is_ref_keyword) {
			add_error(
				status,
				"ref_function_binding",
				`'ref' cannot declare a function-typed binding`,
				decl.start,
			);
		}
		// A func-typed BINDING takes the initializer's address: the lambda (or
		// named function) is invoked through the variable's func value with a
		// BORROWED argument, so pass-by-value normalization must not apply to
		// it.
		if (decl.value?.node_type === "func") {
			(decl.value as FunctionNode).address_escaped = true;
		} else if (decl.value?.node_type === "value") {
			const fn = functions_named(status, (decl.value as ValueNode).value).at(-1);
			if (fn) fn.address_escaped = true;
		}
		// A `null` initializer needs a nullable func binding (`func?` / `Func<...>?`).
		// The keyword spelling's type is otherwise empty, which would sail
		// through the generic type match ("unknown target = ok").
		if (
			decl.value?.node_type === "value" &&
			(decl.value as ValueNode).value === "null" &&
			!(decl.type.name === "func" && decl.type.is_nullable)
		) {
			add_error(
				status,
				"cannot_assign_null",
				`cannot assign null to a non-nullable func — declare it 'func?' (or 'Func<...>?')`,
				decl.value.start,
			);
		}
		if (decl.func_return_type) {
			check_type_exists(decl.func_return_type, status, -1);
			const materialized = materialize_type(decl.func_return_type, status);
			if (materialized.name) {
				decl.func_return_type = materialized;
				instantiate_generic_type(decl.func_return_type, status);
			}
		}
		for (const param of decl.func_params) {
			if (param.type.name) {
				check_type_exists(param.type, status, param.type_start!);
				param.type = materialize_type(param.type, status);
				instantiate_generic_type(param.type, status);
			}
		}

		if (decl.value && decl.value.node_type === "func") {
			// The function-type signature on the left (decl.func_params) supplies
			// the parameter types; the anonymous function on the right
			// (decl.value) supplies the parameter names. Merge the left-hand
			// types into the right-hand params by position when the right-hand
			// param has no type of its own.
			const value_func = decl.value as FunctionNode;
			const lhs_params = decl.func_params;
			if (value_func.params.length === lhs_params.length) {
				for (let i = 0; i < value_func.params.length; i++) {
					if (!value_func.params[i].type.name && lhs_params[i].type.name) {
						value_func.params[i].type = lhs_params[i].type;
						value_func.params[i].type_start = lhs_params[i].type_start;
						value_func.params[i].is_moved ||= lhs_params[i].is_moved;
					}
					if (lhs_params[i].func_params && !value_func.params[i].func_params) {
						// A nested func parameter carries its own signature —
						// copy it so the lambda body can call through it.
						value_func.params[i].func_params = lhs_params[i].func_params;
						value_func.params[i].func_return_type = lhs_params[i].func_return_type;
					}
				}
			}
			if (decl.func_return_type && !value_func.return_type.name) {
				value_func.return_type = decl.func_return_type;
				check_merged_missing_return(value_func, status);
			}
			// Arity + parameter types + result must match the declared
			// signature (runs after the merge, so inferred parts compare
			// equal).
			check_func_argument_signature(
				{ func_params: lhs_params, func_return_type: decl.func_return_type },
				decl.value,
				status,
				value_func.start,
			);

			status.stack.push(decl);
			check_node(decl.value, status);
			status.stack.pop();
			// Only a CAPTURING lambda needs the func-typed StackValue below:
			// the checker re-routes its calls through the value path (a direct
			// call cannot pass the env), and that path resolves via
			// `status.values`. A capture-free declaration-lambda keeps the
			// Phase-1 shape — returning here leaves its name resolving as the
			// direct function (`func`), which the arg type-check relies on.
			// A `var` the function reassigns (`s = (int x, out int) => ...`)
			// is a func value too: it needs the StackValue to be assigned.
			if (
				!(decl.value as FunctionNode).captures?.length &&
				!(
					declaration === "var" &&
					status.current_function &&
					is_whole_assigned(status.current_function, decl.name)
				)
			) {
				return;
			}
			if (!(decl.value as FunctionNode).captures?.length) decl.lambda_is_value = true;
		} else if (decl.value) {
			if (decl.value.node_type === "value") {
				// Signature compatibility for a named-function initializer
				// (`var func (int, out int) f = takes_string`): the function's
				// params (minus the `out` return slot, which type_from_value
				// doesn't count) must match the declared signature in count
				// and type.
				const fn = functions_named(status, (decl.value as ValueNode).value).at(-1);
				// A func-typed LOCAL (a capturing closure) is not a named
				// function to materialize: the build must read the local's
				// descriptor (and mv it), not synthesize a static one.
				const is_value_local = status.values.some(
					(v) => v.name === (decl.value as ValueNode).value,
				);
				if (fn && !is_value_local) {
					// Stamp the resolution: the build materializes the closure
					// descriptor at this value site (CLOSURE.md).
					(decl.value as unknown as { resolved_function?: FunctionNode }).resolved_function = fn;
					demand_body(fn);
				}
				// Arity + parameter types + result must match the declared
				// signature (named function, or a func-typed value — whose
				// own declaration supplies the signature).
				check_func_argument_signature(
					{
						func_params: decl.func_params,
						func_return_type: decl.func_return_type,
					},
					decl.value,
					status,
					decl.value.start,
				);
			}
			status.stack.push(decl);

			const old_expected_type = status.expected_type;
			status.expected_type = decl.type;
			const result = check_node(decl.value, status);
			status.expected_type = old_expected_type;

			// A destructuring temp (`_tuple_dst_N = pairs.at(i)`) byte-copies
			// an ELEMENT of an array, `List` or `Map` (`ref out`): its owning
			// fields are still owned by the slot, so record the provenance — the
			// binding gate below must not infer a transfer from it.
			if (
				decl.name.startsWith("_tuple_dst_") &&
				decl.value?.node_type === "access" &&
				(decl.value as AccessNode).access.node_type === "access_func" &&
				((type_from_value_node((decl.value as AccessNode).target, status)?.is_array ?? false) ||
					call_returns_borrow(decl.value))
			) {
				if (!status.tuple_dst_from_array) status.tuple_dst_from_array = new Map();
				const in_array = type_from_value_node((decl.value as AccessNode).target, status)?.is_array;
				status.tuple_dst_from_array.set(decl.name, in_array ? "array" : "container");
			}

			// A NESTED-array row binding (`var row = g.at(i)`) BORROWS the
			// inner buffer the outer array owns: stamp the transfer-to-outer
			// contract so neither backend emits a scope-exit free for the row
			// (the outer's cleanup reclaims it exactly once).
			if (
				decl.value?.node_type === "access" &&
				(decl.value as AccessNode).access.node_type === "access_func" &&
				(((decl.value as AccessNode).access as AccessFunctionCallNode).inline_nested_access ===
					true ||
					((decl.value as AccessNode).access as AccessFunctionCallNode).returns_row === true ||
					((decl.value as AccessNode).access as AccessFunctionCallNode).view_row_read === true)
			) {
				decl.transferred_to_outer = true;
			}

			if (result) {
				// BASE↔CASE enum conversion (PERF_PLAN item 13(3)): stamp the
				// direction and skip the plain type check — the backends emit
				// the conversion (see AssignmentNode.enum_case_conversion).
				const conversion_direction = case_base_conversion_direction(
					decl.type?.name,
					type_from_value_node(decl.value, status)?.name,
					status,
				);
				if (conversion_direction === "case_to_base") {
					decl.enum_case_conversion = { direction: conversion_direction };
				} else {
					lift_literal_arms(decl.value, decl.type);
					check_type_and_value_match(
						decl.type,
						type_from_value_node(decl.value, status),
						coercion_value(decl.value, status, decl.type),
						status,
						decl.value.start,
						"declaration",
					);
				}
			}

			if (!decl.type.name) {
				decl.type = type_from_value_node(decl.value, status);
				drop_inferred_value_ref(decl, is_ref_keyword, status);
				promote_reassigned_array(decl, status);
			} else if (decl.type.is_array && decl.value.node_type === "array") {
				const value_type = type_from_value_node(decl.value, status);
				if (value_type.is_array && value_type.length) {
					decl.type.length = value_type.length;
				}
			}

			status.stack.pop();
		}

		reject_same_scope_redeclaration(decl, status);
		status.values.push({
			declaration: declaration,
			name: decl.name,
			// A nullable func binding (`var func? (out int) f`) keeps the
			// nullable `func` marker type so null checks/narrowing see
			// is_nullable; non-nullable bindings store the return type (the
			// historical shape).
			type:
				decl.type.name === "func" && decl.type.is_nullable
					? decl.type
					: decl.func_return_type || decl.type,
			is_set: !!decl.value,
			start: decl.start,
			is_null: !!decl.value && value_may_be_null(decl.value, status),
			const_value: declaration === "const" ? extract_const_value(decl.value) : undefined,
			const_int: const_int_of(declaration, decl, status),
			decl_key: (decl.decl_key ??= {}),
			literal: const_literal(decl),
			constraint: decl.constraint,
			known_terms: known_terms_of(declaration, decl, status),
			func_params: decl.func_params?.map((p) => ({
				name: p.name,
				type: p.type,
				is_moved: p.is_moved,
			})),
			func_return_type: decl.func_return_type,
			is_global: !in_function(status),
			// A func-typed binding initialized from a capturing closure (or
			// from a local that already owns one) owns a heap descriptor and
			// is move-only (CLOSURE.md Phase 2c). Initializing from another
			// mv local transfers ownership, invalidating it. A CALL or
			// access initializer (`var func (out int) f = make()` — a closure
			// factory, direct or method/trait-dispatched) may return a
			// capturing closure too — the caller owns whatever the callee
			// produced — so the binding is conservatively mv (and
			// move-only) as well.
			owns_closure:
				value_owns_closure(decl.value, status) ||
				(!!decl.value &&
					decl.value.node_type !== "func" &&
					decl.value.node_type !== "value" &&
					decl.func_params !== undefined) ||
				undefined,
		});
		// The ownership stamps the backends free by: this binding's first
		// value, then every assignment to it (check_assignment_node).
		const pushed = status.values[status.values.length - 1];
		pushed.closure_decl = decl;
		decl.closure_owner = !!pushed.owns_closure;
		decl.closure_init_owned = !!pushed.owns_closure;
		decl.closure_borrower = borrows_closure(decl.value, status);
		if (decl.value) {
			move_closure_source(decl.value, status);
			// Shadowing a name that offset facts reference (`j < n - d`, now
			// a NEW `d`): the outer facts read the wrong variable from here
			// on — sweep them.
			invalidate_token_facts(decl.name, status);
			track_assignment_bounds(decl.name, decl.value, status);
			// A fresh no-argument List constructor starts at length 0 — the
			// seed fact the push/pop effect model maintains exactly.
			record_fresh_list_length(decl.name, decl.value, status);
		}
	} else {
		// `var int[] b = [1, 2, 3]` that is later assigned as a whole
		// (`b = grow(n)`) can't live in fixed storage sized by its first
		// value: it is the heap array `Array<int>` names.
		if (
			declaration === "var" &&
			decl.type.storage_kind === "stack_array" &&
			!decl.type.length &&
			!decl.type.elem &&
			!decl.type.is_view &&
			!decl.type.is_ref &&
			status.current_function &&
			reassigned_with_other_length(status.current_function, decl, true)
		) {
			decl.type.storage_kind = "heap_array";
		}
		// A file-scope `const Array<int> T = [...]` is static data, exactly
		// like `const int[] T = [...]`: a heap array needs code to build it,
		// and file scope runs none (C emitted a malloc outside any function,
		// aarch64 a malformed `ldr x9, [T]`). Being const, it can never be
		// reassigned, so the static form is the same value.
		if (
			declaration === "const" &&
			!in_function(status) &&
			decl.value?.node_type === "array" &&
			decl.type.storage_kind === "heap_array" &&
			!decl.type.elem &&
			!decl.type.is_view &&
			!decl.type.is_ref &&
			!decl.type.is_nullable_array
		) {
			decl.type = clone_type(decl.type);
			decl.type.storage_kind = "stack_array";
		}
		if (declaration === "const" && in_function(status)) {
			note_static_array_candidate(decl, status);
		}
		if (decl.type.name) {
			check_type_exists(decl.type, status, decl.type_start!);
		}
		// Materialize tuple / anonymous enum types into generated types
		decl.type = materialize_type(decl.type, status);
		// A generic container used only as an explicit local declaration type
		// (e.g. `var List<string> xs` where the value comes from a call rather
		// than a `List<string>()` construction) needs the monomorphized form
		// materialized so build/codegen resolves it.
		instantiate_generic_type(decl.type, status);

		if (decl.value) {
			if (!check_heap_array_binding(decl, status)) return false;
			watch_initial_arms(decl);
			status.stack.push(decl);

			const old_expected_type = status.expected_type;
			status.expected_type = decl.type;
			// A may-be-null value may initialize a nullable binding — a
			// declared `T?`, or an inferred copy of a nullable read (`var z =
			// x`); the binding inherits the null state (decl_starts_null).
			const old_allow_null = status.allow_null_value;
			if (
				decl.type.is_nullable_array ||
				(decl.type.is_nullable && !decl.type.is_array) ||
				(!decl.type.name && decl.value.node_type === "value")
			) {
				status.allow_null_value = true;
			}
			const result = check_node(decl.value, status);
			status.allow_null_value = old_allow_null;
			status.expected_type = old_expected_type;

			// ERRORS_PLAN: a postfix `!` anywhere in the initializer RETURNS
			// from the enclosing function BEFORE this binding is assigned —
			// stamp the binding's name on each node so both backends' fail
			// paths skip the (still empty) slot in their reclaim walks. The
			// walk stops at nested funcs: a p! inside a lambda returns from
			// the lambda, not from this declaration's scope.
			{
				const stamp_in_flight = (n: BaseNode | undefined): void => {
					if (!n || typeof n !== "object") return;
					if (n.node_type === "func") return;
					if (n.node_type === "op" && (n as unknown as OperationNode).op === "p!") {
						(n as unknown as OperationNode).in_flight_binding = decl.name;
					}
					for (const key of Object.keys(n as unknown as Record<string, unknown>)) {
						if (key === "parent" || key === "scope") continue;
						const v = (n as unknown as Record<string, unknown>)[key];
						if (Array.isArray(v)) {
							for (const item of v) {
								if (item && typeof item === "object" && "node_type" in (item as object)) {
									stamp_in_flight(item as BaseNode);
								}
							}
						} else if (v && typeof v === "object" && "node_type" in (v as object)) {
							stamp_in_flight(v as BaseNode);
						}
					}
				};
				stamp_in_flight(decl.value);
			}

			// A destructuring temp (`_tuple_dst_N = pairs.at(i)`) byte-copies
			// an ELEMENT of an array, `List` or `Map` (`ref out`): its owning
			// fields are still owned by the slot, so record the provenance — the
			// binding gate below must not infer a transfer from it.
			if (
				decl.name.startsWith("_tuple_dst_") &&
				decl.value?.node_type === "access" &&
				(decl.value as AccessNode).access.node_type === "access_func" &&
				((type_from_value_node((decl.value as AccessNode).target, status)?.is_array ?? false) ||
					call_returns_borrow(decl.value))
			) {
				if (!status.tuple_dst_from_array) status.tuple_dst_from_array = new Map();
				status.tuple_dst_from_array.set(decl.name, "array");
			}

			// A NESTED-array row binding (`var row = g.at(i)`) BORROWS the
			// inner buffer the outer array owns: stamp the transfer-to-outer
			// contract so neither backend emits a scope-exit free for the row
			// (the outer's cleanup reclaims it exactly once).
			if (
				decl.value?.node_type === "access" &&
				(decl.value as AccessNode).access.node_type === "access_func" &&
				(((decl.value as AccessNode).access as AccessFunctionCallNode).inline_nested_access ===
					true ||
					((decl.value as AccessNode).access as AccessFunctionCallNode).returns_row === true ||
					((decl.value as AccessNode).access as AccessFunctionCallNode).view_row_read === true)
			) {
				decl.transferred_to_outer = true;
			}

			if (result) {
				// BASE↔CASE enum conversion (PERF_PLAN item 13(3)): stamp the
				// direction and skip the plain type check — the backends emit
				// the conversion (see AssignmentNode.enum_case_conversion).
				const conversion_direction = case_base_conversion_direction(
					decl.type?.name,
					type_from_value_node(decl.value, status)?.name,
					status,
				);
				if (conversion_direction === "case_to_base") {
					decl.enum_case_conversion = { direction: conversion_direction };
				} else {
					lift_literal_arms(decl.value, decl.type);
					check_type_and_value_match(
						decl.type,
						type_from_value_node(decl.value, status),
						coercion_value(decl.value, status, decl.type),
						status,
						decl.value.start,
						"declaration",
					);
				}
			}

			// STRUCT_PLAN_3 B4 — trait handles are boxed, mv values. The
			// former two-tier copy rules collapse into ownership rules:
			//   - `var Rule b = a` (trait from trait, no keyword) would alias
			//     the handle — rejected, exactly like a class alias (Phase A):
			//     spell `mv` to transfer it.
			//   - `var Rule r = heading` (a bare value-struct local) BOXES it —
			//     an implicit mv: the donor is invalidated here.
			//   - `var Rule r = HeadingV()` (a fresh temporary) boxes freely.
			//   - Borrows and views cannot be boxed (T2), and neither can a
			//     computed/field value whose owner stays behind (`holder.field`
			//     — the box would share the field's owned state).
			if (
				is_trait_type(decl.type.name, status) &&
				!decl.type.is_array &&
				!decl.type.is_ref &&
				!decl.type.is_view &&
				decl.value.node_type === "value"
			) {
				const src_name = value_from_value_node(decl.value);
				const src_sv = /^[A-Za-z_][A-Za-z0-9_]*$/.test(src_name ?? "")
					? status.values.findLast((v) => v.name === src_name)
					: undefined;
				if (
					src_sv &&
					is_trait_type(src_sv.type.name, status) &&
					src_sv.type.name === decl.type.name
				) {
					if (declaration === "mv" || (decl.value as ValueNode).is_moved) {
						// A handle mv (`var Rule b = mv a`, either spelling):
						// the donor is invalidated (the generic mv machinery
						// below stamps it too); the new binding aliases the same
						// box — the donor's anchor slot stays the instance's
						// single owner, the same shape a moved class local takes.
						(decl.value as ValueNode).is_moved = true;
						move_variable(src_name!, status);
					} else {
						add_error(
							status,
							"cannot_copy_trait",
							`cannot copy a trait handle — use 'mv ${src_name}' to transfer it, or box a fresh instance`,
							decl.value.start,
						);
					}
				} else if (src_sv && (src_sv.type.is_ref || src_sv.type.is_view)) {
					add_error(status, "boxing_owns_instance", boxing_owns_error(), decl.value.start);
				} else if (src_sv && is_value_struct_conformer(src_sv.type.name, decl.type.name!, status)) {
					// Boxing a borrowed mv-struct parameter is an implicit mv of a
					// value with no owner to give (B3).
					const boxing_param_error = borrowed_param_transfer_error(
						enclosing_function_param(status, src_name),
						status,
					);
					if (boxing_param_error) {
						add_error(status, "borrowed_parameter_transfer", boxing_param_error, decl.value.start);
					} else {
						// Boxing a bare value-struct local is an implicit mv (T2):
						// invalidate the donor exactly like a `mv` declaration.
						if (!(decl.value as ValueNode).is_moved) {
							(decl.value as ValueNode).is_moved = true;
						}
						move_variable(src_name!, status);
					}
				}
			} else if (
				is_trait_type(decl.type.name, status) &&
				!decl.type.is_array &&
				!decl.type.is_ref &&
				!decl.type.is_view &&
				decl.value.node_type !== "func_call" &&
				decl.value.node_type !== "value"
			) {
				// A computed or field initializer of CONCRETE struct type — the
				// box would share its owned state with the owner that stays
				// behind. (A trait-typed initializer here is a pointer the
				// callee already owns — the method-return path, unchanged.)
				// A branching initializer whose arms are uniformly fresh
				// temporaries of one conformer (or of the trait itself) joins
				// into a temp and boxes the winner — the same free contract a
				// direct func_call initializer takes.
				const init_type = type_from_value_node(decl.value, status);
				if (
					is_value_struct_conformer(init_type.name, decl.type.name!, status) &&
					!boxable_branch_trait_name(decl.value, decl.type.name!, status)
				) {
					add_error(status, "boxing_owns_instance", boxing_owns_error(), decl.value.start);
				}
			}

			copy_stack_array_binding(decl, status);

			if (!decl.type.name) {
				decl.type = type_from_value_node(decl.value, status);
				drop_inferred_value_ref(decl, is_ref_keyword, status);
				promote_reassigned_array(decl, status);
				// A constructor call inside a generic body defers (see the
				// type_params deferral in check_function_call_node), leaving the
				// call's type unstamped — so inference would come up empty. Stamp
				// the declared type from the call's written form
				// (`var items = Buffer<T>()` → `Buffer<T>`): exactly what an
				// explicit annotation would have said, so monomorphization
				// substitutes it identically.
				if (
					!decl.type.name &&
					status.type_params.length > 0 &&
					decl.value.node_type === "func_call"
				) {
					const call = decl.value as FunctionCallNode;
					if (call.type_args?.length) {
						const constructed = new Type(call.name);
						constructed.type_args = call.type_args;
						decl.type = constructed;
					}
				}
				// `const m = xs.at_or_null(i)` over a data enum: the slot would
				// need a null flag a data enum doesn't have (check_type_exists
				// rejects the spelled `Maybe?`). `xs.at_or_null(i) ?? …` is fine.
				if (decl.type.is_nullable && !decl.type.is_array && !status.is_library_instance) {
					const name = decl.type.name;
					if (status.enums.findLast((e) => e.name === name)?.has_associated_data) {
						add_error(
							status,
							"nullable_type_not_supported",
							`Nullable type '${type_name(decl.type)}' is not supported: enums with associated data have no separate null flag — give a fallback value ('… ?? .some_case')`,
							decl.value.start,
						);
					}
				}
			} else if (decl.type.is_array && decl.value.node_type === "array") {
				const value_type = type_from_value_node(decl.value, status);
				if (value_type.is_array && value_type.length) {
					decl.type.length = value_type.length;
				}
			}

			track_ctor_null_paths(decl, status);

			status.stack.pop();
		}

		// An owning binding of an element read (`const s = a.at(0)` over `mv`
		// structs) would alias the slot: the copy must be spelled. A
		// destructure's temp (`var [mv k, mv v] = pairs.at(i)`) is not a
		// binding the user wrote — its fields move straight out — so it
		// takes the deep copy itself.
		if (!is_ref_keyword && declaration !== "mv") {
			if (decl.name.startsWith("_tuple_dst_")) {
				if (element_read_needs_copy(decl.value, decl.type, status)) decl.copy_on_bind = true;
			} else if (decl.is_loop_iterator && is_array_element_borrow(decl.value, decl.type, status)) {
				// A for-of iterator over an array of owning structs is freed at
				// the end of each pass, so it takes its own copy: a plain read
				// would share (and free) what the array owns.
				if (element_read_needs_copy(decl.value, decl.type, status)) decl.copy_on_bind = true;
				else {
					const message = element_read_owner_error(decl.value, decl.type, status);
					if (message) add_error(status, "element_read_needs_copy", message, decl.start);
				}
			} else if (!decl.is_loop_iterator) {
				// (A for-of iterator over a List keeps its owning per-iteration
				// load when the body declares a nested function — the desugar's
				// binding, not one the user wrote.)
				const message = element_read_owner_error(decl.value, decl.type, status, true);
				if (message) add_error(status, "element_read_needs_copy", message, decl.value!.start);
			}
		}

		// The mv rule (mv_rule.ts — the same predicate the parameter check
		// enforces): `mv` on a non-owning type transfers nothing, so a `mv`
		// FIELD or BINDING of one is rejected (`mv int count`, `mv x = 5`).
		// By this point decl.type is final for both shapes (declared, or
		// inferred from the initializer above). Func-typed bindings are
		// exempt — their slot types carry the RETURN type, and the mv marker
		// there transfers the closure descriptor. A MONOMORPHIZED struct's
		// field walk re-checks substituted clones: a `mv T` field whose
		// concrete binding owns nothing (Box<int>'s `mv int __value`) is the
		// documented no-op degradation (B1 — ownership derives from the
		// substituted type), so the clone replay stands down; the TEMPLATE
		// declaration was already validated with its type params in scope.
		const scope_is_mono_struct = !!(decl.scope as { source_type_args?: unknown[] } | undefined)
			?.source_type_args?.length;
		if (
			declaration === "mv" &&
			!decl.func_params &&
			!status.is_mono_body_recheck &&
			!scope_is_mono_struct
		) {
			const mv_error = mv_type_error(decl.type, status);
			if (mv_error) {
				add_error(status, "mv_not_allowed_for_type", mv_error, decl.start);
			}
		}

		// The ownership-spelling rule, fresh side: `mv` marks a TRANSFER — a
		// fresh value (a literal, a constructor/factory call, a computed
		// expression) has no owner to surrender, so the marker on its
		// initializer spells nothing and is rejected (`mv n = "bob"`,
		// `mv l = List<int>()`). The transfer shapes keep the marker: a bare
		// variable reads (`mv other = thing`), and a swap-extraction /
		// destructuring binding (an access RHS — the field the binding takes
		// is revalidated, its donor moved). Struct/trait FIELDS are exempt:
		// there `mv` is the slot's ownership DECLARATION (the field
		// requirement in check_struct_node), never a transfer marker, so
		// `mv string? text = null` is the required spelling, not a fresh-mv
		// violation. Func-typed slots are exempt too — the marker there
		// transfers the closure descriptor.
		if (
			declaration === "mv" &&
			decl.value &&
			!decl.swap &&
			!decl.func_params &&
			decl.type.name !== "func" &&
			!decl.is_trait_field &&
			!status.is_mono_body_recheck &&
			!scope_is_mono_struct &&
			decl.scope?.node_type !== "struct" &&
			decl.scope?.node_type !== "trait"
		) {
			const value_is_bare_variable =
				decl.value.node_type === "value" &&
				/^[A-Za-z_][A-Za-z0-9_]*$/.test((decl.value as ValueNode).value);
			if (!value_is_bare_variable && decl.value.node_type !== "access") {
				// Quick fix: rewrite the keyword to `var` — the slot keeps its
				// declaration (dropping `mv` outright would turn the binding
				// into an assignment to an undeclared name). The keyword span
				// covers both source shapes: `mv n = …` and the parser's
				// `var mv n = …` canonical rewrite (keyword_text stays "var"
				// there, with " mv" consumed after it).
				const keyword_len =
					decl.keyword_text === "var" ? "var mv".length : (decl.keyword_text?.length ?? 0);
				const fix =
					decl.keyword_start !== undefined && keyword_len > 0
						? {
								title: "Use `var`",
								param_start: decl.start,
								replace_start: decl.keyword_start,
								replace_end: decl.keyword_start + keyword_len,
								replace_text: "var",
							}
						: undefined;
				add_error(
					status,
					"mv_transfers_nothing",
					`'mv' on '${decl.name}' transfers nothing — the initializer is a fresh value with no owner to surrender; declare it without 'mv'`,
					decl.value.start,
					fix,
				);
			}
		}

		// View-binding enforcement. By this point decl.type is final (declared or
		// inferred), and `view` keyword decls have been normalized to `const`.
		//   - Rule 1: `view hi = expr` requires the value to actually be a view
		//     (e.g. a .slice() result). Binding an owned value with `view` is a
		//     mistake — the user probably meant `const`.
		//   - Rule 3: a `var`/`const`/`mv` declaration whose *inferred* type is a
		//     view must opt in explicitly — either with the `view` keyword
		//     (`view hi = ...`) or a `view` type modifier (`var view T v = ...`).
		//     This keeps the borrow semantics visible at the declaration site.
		//   - `view t = n.tag` lends a whole string: `t` is a `string` its owner
		//     still frees, as `const t = xs.at(0)` is.
		const lent = is_view_keyword ? lent_string_sources(decl.value, status) : undefined;
		if (lent) {
			decl.type = clone_type(decl.type);
			decl.type.is_view = false;
			decl.is_lent_string = true;
		}
		if (is_view_keyword && decl.value && !decl.type.is_view && !lent) {
			add_error(
				status,
				"view_binding_requires",
				`'view' binding requires a view value (e.g. a .slice() result), got ${decl.type.name}`,
				decl.value.start,
			);
		}
		if (!is_view_keyword && !declared_type_is_view && decl.type.is_view && decl.value) {
			add_error(
				status,
				"view_binding_needs_view",
				`binding a view requires the 'view' keyword (e.g. 'view name = ...' or 'var view name = ...')`,
				decl.value.start,
			);
		}

		// `ref`-binding enforcement (STRUCT_PLAN_3 Phase A). A ref binding is a
		// spelled alias to a heap-resident instance (`ref Box<Token> q = b`):
		//   - reference-shaped (pointer-backed) values only — an interior
		//     borrow of a value struct is not in A (use `view` for slices);
		//   - requires a source (a binding/alias/field/call result), which is what
		//     makes it an alias and not a fresh owned value.
		// The ELEMENT BORROW (docs/HANDLERS.md Stage 4, the dynamic-tree
		// dispatch) is the one sanctioned interior borrow: `ref T x =
		// container.at(i)` binds the SLOT itself — the site rewrites to the
		// library's `slot_ptr` primitive and the build emits the returned
		// pointer directly. The borrow's lifetime is policed by the ordinary
		// rules: the alias records the container as its borrow owner, so any
		// `ref self` call rooted at the container (push/pop/set — anything
		// that may resize or displace the slab) invalidates it, and it dies
		// with its binding.
		const ref_src = is_ref_keyword ? ref_alias_source_name(decl.value) : undefined;
		if (is_ref_keyword) {
			const slot_load = element_slot_load(decl.value, status);
			if (slot_load) {
				// Rewrite the element read to the container's slot-borrow
				// primitive; the stamp tells the builds to emit the returned
				// pointer bare.
				slot_load.name = slot_load_primitive(slot_load);
				// The `with` slot takes no arguments; get_or_insert keeps its
				// `make` lambda alongside the key.
				if (slot_load.is_with_slot) slot_load.params = [];
				(slot_load as unknown as { is_element_slot_load?: boolean }).is_element_slot_load = true;
				// Restamp the call's type: the primitive returns the slot
				// ADDRESS (`ptr T`), not the loaded value (`out T` the `at`
				// read carried). Without the pointer flag, a FLOAT pointee
				// hits both backends' float-return marshal (`fmov x0, d0`)
				// and the returned address is destroyed before the alias
				// store — `ref f = list.at(i)` over floats segfaulted.
				const pointee = new Type(
					decl.type.name || (slot_load as AccessFunctionCallNode).type?.name,
				);
				pointee.is_pointer = true;
				(slot_load as AccessFunctionCallNode).type = pointee;
			} else {
				// (An inferred type isn't on the declaration yet.)
				const value_type = decl.value && type_from_value_node(decl.value, status);
				const bound = decl.type.name ? decl.type : value_type;
				if (bound?.name && !is_class_type(bound.name, status)) {
					// The `view` suggestion is only real for types that HAVE
					// slices (string/array) — `view P` is not a binding form
					// for a value struct or scalar, so the fallback names the
					// actual fixes: a plain binding, or `Box<T>` if the alias
					// (shared writes) was the point.
					const sliceable = bound.name === "string" || bound.is_array;
					const copy_read = element_copy_read_name(decl.value, status);
					add_error(
						status,
						"ref_to_copy",
						copy_read
							? `'ref' can't alias the copy '${copy_read}' returns — borrow the element with '.at(i)', or use a plain binding`
							: sliceable
								? `'ref' binds an alias to a heap-resident instance (a Box<T>); use 'view' for a slice of '${bound.name}'`
								: `'ref' binds an alias to a heap-resident instance (a Box<T>) — use a plain binding, or 'Box<${bound.name}>' if you need an alias`,
						decl.start,
					);
				}
				if (decl.value && !ref_src && decl.value.node_type === "value") {
					add_error(
						status,
						"ref_needs_binding",
						`'ref' requires an existing binding to alias, got an owned value`,
						decl.value.start,
					);
				}
				// A bare-call / constructor initializer produces a FRESH owned value —
				// there is nothing to alias (§A1: calls trigger only when classified
				// borrow-returning, which ref_alias_source_name already filters). The
				// value-node arm above catches bare variables that are not sources;
				// this arm catches `ref Box q = make()` / `= Box(0)` / `= null`.
				if (decl.value && !ref_src && decl.value.node_type !== "value") {
					add_error(
						status,
						"ref_needs_binding",
						`'ref' requires an existing binding to alias, got an owned value`,
						decl.value.start,
					);
				}
			}
			// `ref q = mv p` is contradictory — an alias never takes ownership
			// (§A3.3: ref can mutate, never transfer).
			if (decl.value && (decl.value as ValueNode).is_moved) {
				add_error(
					status,
					"mv_through_ref",
					`'ref' binds an alias — 'mv' cannot transfer through it`,
					decl.value.start,
				);
			}
		}

		// A prefix-`mv` declaration (`mv T r = src`) is an ownership TRANSFER
		// (STRUCT_PLAN_3 Phase A binding table) — but the parser only stamps
		// `is_moved` for the expression form (`mv T r = mv src`). Without the
		// stamp every downstream transfer rule misfires: a mv-struct source
		// hits the "cannot copy" error below (the prescribed `mv` was written!),
		// and a class source silently ALIASES (class_alias_of) instead of
		// transferring. Stamp the bare-variable initializer here so the whole
		// existing transfer pipeline (moved_variables, both backends' alias
		// classification) sees the transfer. The swap form keeps its own path.
		if (
			declaration === "mv" &&
			!decl.swap &&
			decl.value?.node_type === "value" &&
			!(decl.value as ValueNode).is_moved &&
			// A bare VARIABLE initializer is the transfer the prefix spells.
			// A fresh literal (`mv label = ""` on an owning field) has no
			// donor — stamping it moved would make every later read of the
			// literal a use-after-mv.
			/^[A-Za-z_][A-Za-z0-9_]*$/.test((decl.value as ValueNode).value)
		) {
			(decl.value as ValueNode).is_moved = true;
		}

		// A string literal bound to a const has a known, invariant length.
		// Record it on the type so the bounds verifier can prove
		// `i < str.length` for `str.at(i)` (mirrors array-literal length).
		// For var declarations the length is also known at declaration time,
		// but can change on reassignment — the constraint checker only uses
		// it during the current call, before any reassignment.
		if (
			decl.type.name === "string" &&
			decl.value &&
			decl.value.node_type === "value" &&
			(decl.value as any).value.startsWith('"') &&
			(decl.value as any).value.endsWith('"')
		) {
			const lit = (decl.value as any).value;
			const len = string_literal_length(lit);
			decl.type.length = new ValueNode(decl.value.start, len.toString(), new Type("int"));
		}

		// A struct that transitively owns a heap resource (List/Map via a Buffer
		// field, Buffer/File/HandleBuffer via a resource-releasing #destroy, or any
		// struct with a class field) cannot be byte-copied from another variable —
		// both copies would free the same backing data (double-free). Only a
		// bare-variable copy is rejected here; a fresh allocation (constructor /
		// function return) is a mv, not a copy, and member-access copies (e.g.
		// `var Buffer old = self.field`) are left to the field machinery. Use
		// .copy() for a deep copy or `mv` to transfer ownership. A struct whose
		// #destroy only resets fields (no raw block) is NOT mv and may copy.
		// A `ref` binding is an alias, spelled (Phase A) — never a copy; the
		// alias classification below owns it.
		if (
			decl.value?.node_type === "value" &&
			!decl.value.is_moved &&
			!(decl.value as ValueNode).is_enum_shorthand &&
			!is_ref_keyword &&
			!lent
		) {
			// A `ref` source (`var c = p` over `ref Named p`) is copied all
			// the same: the binding is not an alias (drop_inferred_value_ref).
			const val_type = deref_value_struct(type_from_value_node(decl.value, status), status);
			// D3: a string LITERAL (or null) is a fresh value, not a copy of an
			// existing binding — the mv-type copy rule below must not fire
			// on it. (For structs this shape is unreachable: a constructor is a
			// func_call, never a bare value.)
			const raw = (decl.value as ValueNode).value;
			const fresh_value =
				typeof raw === "string" && ((raw.startsWith('"') && raw.endsWith('"')) || raw === "null");
			const owning_enum =
				val_type.name && status.enums.findLast((e) => e.name === val_type.name && e.is_owning);
			const box_binding = val_type.name && is_box_type(val_type.name, status.structs);
			// B1: a declared `mv struct` binding moves (the flag wins over
			// the inferred walk — a string-only `mv struct` is still
			// move-only). B1a: a declared `mv enum` binding likewise.
			// B2: a `Box<T>` binding owns its pointee — a bare copy shares it.
			if (!fresh_value && val_type.name && is_owning_struct_type(val_type, status)) {
				add_error(
					status,
					"cannot_copy_string",
					val_type.name === "string"
						? `cannot copy a string by value — it owns its bytes; use 'mv' to transfer it, or .copy() for a deep copy`
						: `cannot copy '${val_type.name}' by value — it owns heap resources; use 'mv' to transfer it, or .copy() for a deep copy`,
					decl.value.start,
				);
			} else if (box_binding && !is_class_type(val_type.name, status)) {
				// A class-stamped Box source is ALIASABLE — the spelled-alias
				// error below is the precise one ("use 'ref' to share it"), so
				// the generic box-copy error only speaks for sources that can
				// never alias.
				add_error(
					status,
					"cannot_copy_box",
					`cannot copy a Box binding by value — it owns its pointee; use mv`,
					decl.value.start,
				);
			} else if (owning_enum) {
				add_error(
					status,
					"cannot_copy_mv_enum",
					`cannot copy '${val_type.name}' by value — it is a \`mv enum\`; use mv`,
					decl.value.start,
				);
			}
		}
		// The chained form (`const q = h?.p`) copies the field out just the
		// same; it has no swap, so the copy must be spelled (`h?.p?.copy()`).
		if (!is_ref_keyword) {
			const chain_message = null_chain_field_copy_error(decl.value, status);
			if (chain_message)
				add_error(status, "null_chain_copies_owning_field", chain_message, decl.value!.start);
		}
		// Copying a mv struct out of a field (`var X b = obj.field`)
		// duplicates the backing pointer; the field must be moved out with a swap
		// that revalidates it (`var X b = mv obj.field swap <replacement>`).
		// `mv` without a swap would leave the field holding a moved-out value.
		// A struct whose ONLY ownership is `string` fields is a BORROW when
		// copied (string-only struct locals aren't auto-destroyed), so it may be
		// read out of a field by value.
		// The unwrapped `T` of a nullable/array type argument's wrapper
		// (`list.at(0)` on a `List<string?>`) reads as the `T` itself — a
		// borrow, exactly like `List<string>.at(0)`.
		if (
			decl.value?.node_type === "access" &&
			(decl.value as AccessNode).access.node_type === "access_field" &&
			!((decl.value as AccessNode).access as AccessFieldNode).generic_unwrap
		) {
			const field_type = type_from_value_node(decl.value, status);
			// A trait-typed field (B5) holds an owned handle: a plain read
			// borrows it (the owner still frees it), and `mv` out of it takes
			// the same swap revalidation an owning struct field does.
			const field_is_trait =
				!!field_type.name &&
				!field_type.is_ref &&
				!field_type.is_array &&
				status.traits.some((t) => t.name === field_type.name);
			if (
				field_type.name &&
				(is_owning_struct_type_requiring_move(field_type, status) || field_is_trait)
			) {
				const access_field = (decl.value as AccessNode).access as AccessFieldNode;
				const field_name = access_field.name;
				// A destructuring binding off a compiler TEMP (`var [a, b] =
				// make()`): the temp exists only to feed these bindings and is
				// never read again — the transfer is unambiguous, so it is
				// INFERRED without an explicit `mv` (a view binding would
				// dangle: the temp's cleanup frees its fields). A named-source
				// binding (`= pair`) keeps the explicit forms: view (plain),
				// transfer (`mv`).
				const target_name =
					(decl.value as AccessNode).target.node_type === "value"
						? ((decl.value as AccessNode).target as ValueNode).value
						: "";
				const temp_rhs = af_is_destructure_temp(target_name);
				// A destructuring temp seeded by an ARRAY-ELEMENT load
				// (`var [a, b] = pairs.at(i)`) byte-copies the element: its
				// owning fields are still owned by the array slot, so the
				// inferred transfer would free them twice. PLAIN bindings are
				// rejected; an explicit `mv` binding keeps the existing
				// borrow-copy/swap rules, and the generic/variadic flow
				// (`Map`'s pairs-init) keeps its established-sound packing.
				if (
					temp_rhs &&
					status.tuple_dst_from_array?.has(target_name) &&
					!access_field.destructure_move &&
					!status.is_mono_body_recheck &&
					!status.checking_variadic_arg
				) {
					// (`ref` can't bind an array's element.)
					const in_place =
						status.tuple_dst_from_array.get(target_name) === "array"
							? "read its fields in place (`pairs.at(i)._0`)"
							: "bind the element in place (`ref e = pairs.at(i)`)";
					add_error(
						status,
						"cannot_destructure_out",
						`cannot destructure '${field_type.name}' out of an element that still owns it — ${in_place}, or destructure a copy (\`pairs.at(i).copy()\`)`,
						decl.value.start,
					);
				} else if (lent || (!decl.value.is_moved && field_is_trait)) {
					// A plain read of a trait field: a borrow of its handle.
				} else if (!decl.value.is_moved && !temp_rhs) {
					add_error(
						status,
						"cannot_copy_owning_field",
						`cannot copy '${field_type.name}' out of field '${field_name}' by value — it owns heap resources; use 'mv ... swap <replacement>'${field_type.name === "string" ? ", 'view' to borrow it, or .copy() for a deep copy" : ""}`,
						decl.value.start,
					);
				} else if (access_field.swap_follows) {
					// The next statement stores the replacement.
				} else if (!decl.swap) {
					const partial =
						!access_field.destructure_move && !temp_rhs
							? check_partial_move(decl.value, status)
							: undefined;
					if (partial) {
						if (partial.error) {
							const { code, message } = partial.error;
							add_error(status, code, message, decl.value.start);
						}
					} else if (!access_field.destructure_move && !temp_rhs) {
						add_error(
							status,
							"mv_field_needs_swap",
							`mv out of a field requires a swap to revalidate it`,
							decl.value.start,
						);
					} else if (
						temp_rhs &&
						access_field.destructure_move &&
						field_type.name === "string" &&
						!field_type.is_array &&
						!field_type.is_view
					) {
						// A `mv`-destructured STRING field off a DESTRUCTURE TEMP
						// (a shallow copy of unknown provenance — e.g. a
						// literal-seeded variadic slot, `Map(["a", 1])`) lowers
						// as the proven BORROW copy instead of the mv+swap
						// transfer: the temp's bytes may be RODATA, so an owning
						// binding (its unconditional caller-side free) would
						// free a static — the audit run shows it as
						// AUDIT-STALE-FREE. Strings are the borrow-copy
						// convention anyway: a `mv string` call arg has the
						// callee materialize its own copy, and heap bytes stay
						// owned by the slot, whose teardown reclaims them exactly
						// once. A NAMED owner (`var [mv n] = person`) keeps the
						// transfer+revalidation semantics — its fields are
						// uniformly heap (the mv ctor strdup'd them).
						decl.value.is_moved = undefined;
						access_field.destructure_move = undefined;
					} else if (
						temp_rhs &&
						status.current_function &&
						type_from_value_node((decl.value as AccessNode).target, status).name?.startsWith(
							"_Tuple_",
						) &&
						is_owning_value_struct(field_type, status)
					) {
						// Out of a tuple nothing else reads: a partial move, so the
						// tuple's cleanup leaves the field alone. (An empty value
						// swapped in would run the struct's `#destroy` too.)
						decl.value.is_moved = true;
						(decl.value as AccessNode).partial_move = true;
					} else {
						// A mv-DESTRUCTURING binding (`var [mv a] = t`, or a
						// plain binding off a dead temp — inferred): the field
						// only resolves to its position/type at check time
						// (after the destructure rewrite), so the revalidating
						// swap is synthesized here — a fresh default of the
						// field's type, exactly the replacement a hand-written
						// `mv t._0 swap <replacement>` would carry. The build
						// then runs the proven mv+swap pipeline unchanged.
						decl.value.is_moved = true;
						decl.swap = synthesized_swap_value(field_type, decl.value.start, status);
						const errors_before_swap = status.errors.length;
						const swap_ok = check_node(decl.swap, status);
						if (!swap_ok) {
							// The swap is compiler-synthesized, so whatever the
							// failed check reported (e.g. "Parameters missing"
							// for a type whose every constructor needs an
							// argument no zero literal can fill) is an internal
							// diagnosis at a cloned-body position — replace it
							// with one error naming the type and the fix.
							status.errors.length = errors_before_swap;
							add_error(
								status,
								"no_empty_value_for_swap",
								`no empty value of '${field_type.name}' can be synthesized for the transfer swap — give every field a default value, or make owning fields nullable`,
								decl.value.start,
							);
						} else {
							check_type_and_value_match(
								field_type,
								type_from_value_node(decl.swap, status),
								undefined,
								status,
								decl.swap.start,
								"swap",
							);
						}
					}
				} else {
					// Inside a generic struct's body, a swap like `Buffer<TK>()`
					// can't be resolved yet (deferred until monomorphization), so
					// only run the type match when the swap checked successfully.
					const swap_ok = check_node(decl.swap, status);
					if (swap_ok) {
						check_type_and_value_match(
							field_type,
							type_from_value_node(decl.swap, status),
							undefined,
							status,
							decl.swap.start,
							"swap",
						);
					}
				}
			}
		}

		// `var X b = mv a` (no swap) transfers ownership: the source `a` is moved
		// and may not be used again until reassigned. (A swap revalidates it.)
		// (`mv u = t` is only marked as a move after its value was checked.)
		if (
			decl.value?.node_type === "value" &&
			decl.value.is_moved &&
			!reject_borrowed_string_move(decl.value as ValueNode, status, true)
		) {
			// B3: a bare (non-`mv`) parameter of an owning mv struct type is a
			// borrow — no ownership transfer out of it is sound, swap or not
			// (the swap revalidates the callee's copy, not the caller's original).
			const transfer_error = borrowed_param_transfer_error(
				enclosing_function_param(status, (decl.value as ValueNode).value),
				status,
			);
			if (transfer_error) {
				add_error(status, "borrowed_parameter_transfer", transfer_error, decl.value.start);
			} else if (!decl.swap) {
				// A `ref` alias is not the owner (STRUCT_PLAN_3 §A3.3): `mv`
				// cannot transfer through it — mv the owner instead.
				const moved_src = status.values.findLast((v) => v.name === (decl.value as ValueNode).value);
				if (moved_src?.is_ref_binding) {
					add_error(
						status,
						"mv_of_ref",
						`'${(decl.value as ValueNode).value}' is a ref — mv the owner instead`,
						decl.value.start,
					);
				} else {
					// R3: a frozen root (borrowed by a spawned task until the
					// `async` block exits) cannot be moved out — the task's alias
					// would dangle.
					enforce_root_not_frozen((decl.value as ValueNode).value, status, decl.value.start);
					move_variable((decl.value as ValueNode).value, status);
					status.move_donor_nodes ??= new Map();
					status.move_donor_nodes.set((decl.value as ValueNode).value, decl.value);
				}
			} else {
				const donor_type = type_from_value_node(decl.value, status);
				const old_expected_type = status.expected_type;
				status.expected_type = donor_type;
				const swap_ok = check_node(decl.swap, status);
				status.expected_type = old_expected_type;
				if (swap_ok) {
					const swap_type = type_from_value_node(decl.swap, status);
					check_type_and_value_match(
						donor_type,
						swap_type,
						undefined,
						status,
						decl.swap.start,
						"swap",
					);
				}
			}
		}

		check_constraint(decl, status);
		check_unset_array(decl, status);

		// A class-variable copy (`ref Box q = p`) is an object-level alias: it
		// shares p's instance, so it must NOT be destroyed at scope exit (the
		// build side skips it), but unlike a child-group borrow (field/container
		// access) it is intentionally not invalidated by mutating the owner — p
		// and q are the same object, so a mutation through one is visible through
		// the other and the alias stays valid. We therefore leave borrow_depth /
		// borrowed_from unset here (so the invalidation machinery does not fire)
		// and let the build classify the alias syntactically. We do record
		// class_alias_of so reassignment of the owner defers (not eager-frees)
		// its old instance — otherwise the alias would dangle.
		//
		// Phase A: the alias must be SPELLED with `ref`. An unspelled class copy
		// (`var Box q = p`) is a silent alias and is now a compile error.
		const class_alias_src =
			decl.value?.node_type === "value" &&
			!(decl.value as any).is_moved &&
			(decl.value as any).value !== "null" &&
			decl.type.name &&
			is_class_type(decl.type.name, status) &&
			ref_alias_source_name(decl.value) !== undefined
				? (decl.value as ValueNode).value
				: undefined;
		if (!is_ref_keyword && class_alias_src !== undefined && !decl.value?.is_moved) {
			add_error(
				status,
				"aliased_value_copied",
				`'${class_alias_src}' is aliased — use 'ref' to share it, 'mv' to transfer it, or '.copy()' for a deep copy`,
				decl.value!.start,
			);
		}
		if (decl.swap && decl.value?.node_type === "access") {
			reject_read_only_change(decl.value, status, decl.value.start);
		}
		// Deep-const: if the initializer produces a const_ref class reference
		// (extracted from a const source), the declared type inherits the flag
		// even when the user wrote an explicit type annotation — you can't
		// strip const-ness by annotation. Idempotent for inferred types (which
		// already carry the flag). See FOLLOWUP.md "Deep-const".
		if (decl.value && decl.type.name && is_class_type(decl.type.name, status)) {
			const val_type = type_from_value_node(decl.value, status);
			// `const r = state.root` borrows from the variable it reads.
			// (A `ref` alias may be re-pointed at its own value: checked apart.)
			const borrows_const =
				!decl.value.is_moved && !is_ref_keyword && !!read_only_root(decl.value, status);
			if (val_type?.is_const_ref || borrows_const) {
				// The type may be the field's own: flag a copy.
				decl.type = clone_type(decl.type);
				decl.type.is_const_ref = true;
			}
		}
		// What a struct's `view` fields point into, so that reading one after its
		// source changes, or taking the struct out of the source's scope, is an
		// error. (An owned result, like a `string`, holds no borrow.)
		const holds_views = !decl.type.is_view && type_can_carry_view_borrow(decl.type, status);
		const held = held_views(holds_views ? decl.value : undefined, status);
		if ([...held.owners.values()].some((info) => (info.depth ?? 0) > status.scope_depth)) {
			add_error(
				status,
				"borrow_escapes_scope_constructed",
				`borrow escapes its scope — the constructed value would outlive its 'view' source`,
				decl.value!.start,
			);
		}
		set_stale_views(decl.name, held, status);
		// Fold the view-field borrows' depth into the pushed borrow_depth, so the
		// existing escape checks (return / outer-scope assignment, which gate on
		// borrow_depth) fire for view-carrying struct values too.
		// A generic-unwrap read (`_unwrap_N.value` of `list.at(0)`) borrows
		// wherever its hoisted call does.
		const borrow_src = decl.value ? generic_unwrap_source(decl.value) : undefined;
		const is_view = !!decl.type.is_view;
		const pushed_borrow_depth = deepest([
			!borrow_src || lent ? undefined : value_borrow_depth(borrow_src, status, is_view),
			...[...held.owners.values()].map((info) => info.depth ?? status.scope_depth),
		]);
		const edges = lent
			? lent.flatMap((s) => (s.owner === undefined ? [] : [{ ...s, owner: s.owner }]))
			: borrow_src?.is_moved && decl.type.name === "string" && !decl.type.is_array && !is_view
				? [] // `var w = mv v` owns the string `v` gave up.
				: borrowed_edges(borrow_src, status, is_view);
		reject_same_scope_redeclaration(decl, status);
		const views_held = held_view_fields(held);
		status.values.push({
			declaration: declaration,
			name: decl.name,
			type: decl.type,
			is_set: !!decl.value,
			case_binding_of: decl.case_binding_of,
			is_borrowed_coalesce:
				(decl.value as OperationNode | undefined)?.null_array_coalesce ||
				(decl.value as ValueNode | undefined)?.is_borrowed_coalesce ||
				undefined,
			start: decl.start,
			is_null: !!decl.value && value_may_be_null(decl.value, status),
			const_value: declaration === "const" ? extract_const_value(decl.value) : undefined,
			const_int: const_int_of(declaration, decl, status),
			decl_key: (decl.decl_key ??= {}),
			literal: const_literal(decl),
			constraint: decl.constraint,
			known_terms: known_terms_of(declaration, decl, status),
			decl_depth: status.scope_depth,
			borrow_depth: pushed_borrow_depth,
			...edge_fields(edges),
			has_view_borrows: views_held.has_view_borrows,
			view_field_owners: views_held.view_field_owners,
			view_field_source_of: views_held.view_field_source_of,
			view_field_unattributed_owners: views_held.view_field_unattributed_owners,
			view_field_paths: views_held.view_field_paths,
			class_alias_of: class_alias_src,
			is_ref_binding: is_ref_keyword || undefined,
			ref_source: is_ref_keyword ? ref_src : undefined,
			is_slot_borrow: (is_ref_keyword && is_slot_load_value(decl.value)) || undefined,
			is_with_binding: (is_ref_keyword && is_with_slot_value(decl.value)) || undefined,
			lock_depth:
				is_ref_keyword && is_with_slot_value(decl.value)
					? status.scope_depth
					: is_ref_keyword || decl.type?.is_view
						? lock_root_of(decl.value, status)?.lock_depth
						: undefined,
			read_only_borrow:
				(is_ref_keyword && decl.is_loop_iterator && !decl.writable_loop_borrow) || undefined,
			is_loop_item: (decl.is_loop_iterator && !decl.writable_loop_borrow) || undefined,
			is_slot_walk_item: is_slot_walk_value(decl.value) || undefined,
			is_writable_loop_borrow: (is_ref_keyword && decl.writable_loop_borrow) || undefined,
			is_global: !in_function(status),
			// Devirtualization (PERF_PLAN item 11): a trait-typed local built
			// from one known conformer — provable only while the whole-function
			// rebind scan clears the name (see trait_decl_concrete_struct).
			concrete_struct: trait_decl_concrete_struct(decl, status),
		});
		if (decl.value) {
			invalidate_token_facts(decl.name, status);
			track_assignment_bounds(decl.name, decl.value, status);
			record_fresh_list_length(decl.name, decl.value, status);
		}
		// Apply any return-contract bounds stashed while checking the initializer
		// (the variable wasn't in scope during its own initializer check).
		if (status.pending_return_bounds) {
			const pending = status.pending_return_bounds.get(decl.name);
			if (pending) {
				for (const bound of pending) apply_bounds(bound, status);
				status.pending_return_bounds.delete(decl.name);
			}
		}
		// Transfer the call's return-contract bounds (the decoration the
		// nested-call form uses) onto the bound variable, so `const int m =
		// mid(xs)` verifies like `xs.at(mid(xs))` does. `apply_bounds` above
		// records the exact (inclusive/strict) shape of the contract; this
		// adds the same funneled bounds the nested path relies on.
		if (decl.value) {
			apply_return_bounds_to_var(decl.name, call_return_bounds(decl.value), status);
			if (decl.swap) reject_swapped_field(decl.value, status, decl.value.start);
			if (decl.swap) check_swapped_in(decl.value, decl.swap, status, undefined, decl.name);
		}
	}
}

/** What stays true of a `const`: nothing can write to it. */
function known_terms_of(
	declaration: string,
	decl: DeclarationNode,
	status: CheckStatus,
): StackValue["known_terms"] {
	if (declaration !== "const" || !decl.value || decl.type?.is_array) return undefined;
	const terms = declared_terms(decl.value, status);
	return terms.length ? terms : undefined;
}

/**
 * Reject a local declared twice in the same block (`const m = 1` then
 * `const m = 2`). Values are truncated at every scope exit, so an entry at
 * the current depth above the function's base belongs to this very block; a
 * sibling block's binding is gone by now and an outer block's sits at a
 * shallower depth (shadowing stays legal). A re-check of the same node (a
 * generic specialization) carries the same `start` and is not a clash. At
 * file scope a library declaration is exempt: library source is appended
 * after user source, so a user global of the same name is a join artifact,
 * not the same scope. The root's const placeholders (no `decl_depth`) are
 * skipped, so only an earlier statement-order declaration clashes.
 */
function reject_same_scope_redeclaration(decl: DeclarationNode, status: CheckStatus) {
	// A struct/trait field is not a local: a conformer re-declares the
	// trait's fields by design, and field clashes have their own checks.
	const scope_type = (decl.scope as { node_type?: string } | undefined)?.node_type;
	if (scope_type === "struct" || scope_type === "trait" || scope_type === "enum") return;
	const local = in_function(status);
	if (!local && decl.is_library) return;
	const base = local ? status.function_value_base : 0;
	for (let i = status.values.length - 1; i >= base; i--) {
		const v = status.values[i];
		if (v.decl_depth === undefined || v.decl_depth < status.scope_depth) continue;
		if (v.name !== decl.name || v.decl_depth !== status.scope_depth) continue;
		if (v.start === decl.start) return;
		add_error(
			status,
			"variable_already_declared",
			`Variable already declared in this scope: ${decl.name}`,
			decl.start,
		);
		return;
	}
}

/**
 * Check a declaration's constraint (if any), and that its value satisfies it.
 */
function check_constraint(decl: DeclarationNode, status: CheckStatus) {
	if (!decl.constraint) return;

	// Type-check the constraint expression and verify it's boolean
	const saved_length = status.values.length;
	status.values.push({
		declaration: "const",
		name: decl.name,
		type: decl.type,
		is_set: true,
	});
	// Make sibling struct fields visible so a field constraint can reference an
	// earlier field (e.g. `var int y: x < 100`). They're not yet initialized with
	// concrete values at definition time, so only mark them set (no const_value);
	// the constraint then evaluates to `undefined` (unverifiable) rather than a
	// false "not initialized" error. The real check happens at the constructor
	// call site, where each argument is a known value.
	// (A trait's field has no `scope`.)
	const owner = decl.is_trait_field
		? status.traits.find((t) => t.fields.includes(decl))
		: decl.scope?.node_type === "struct"
			? (decl.scope as StructNode)
			: undefined;
	if (owner) {
		for (const field of owner.fields) {
			if (field.name === decl.name) continue;
			let const_value: number | boolean | undefined;
			if (field.value?.node_type === "value") {
				const vn = field.value as ValueNode;
				if (/^[+-]?\d+$/.test(vn.value)) const_value = parseInt(vn.value, 10);
				else if (vn.value === "true") const_value = true;
				else if (vn.value === "false") const_value = false;
			}
			status.values.push({
				declaration: "const",
				name: field.name,
				type: field.type,
				is_set: true,
				const_value,
			});
		}
	}
	const errors = status.errors.length;
	check_node(decl.constraint, status);
	const constraint_type = type_from_value_node(decl.constraint, status);
	if (constraint_type.name && constraint_type.name !== "bool") {
		add_error(
			status,
			"constraint_not_bool",
			`Constraint must be a boolean expression, got ${constraint_type.name}`,
			decl.constraint.start,
		);
	}

	// (A constraint that is itself wrong has been reported.)
	status.values.splice(saved_length, 1);
	if (status.errors.length === errors) check_initial_constraint(decl, status);
	status.values.length = saved_length;
}

/**
 * Extract a compile-time literal value from a declaration's initializer node.
 * Returns a number, string, or boolean for simple literals; undefined otherwise.
 */
/**
 * A `const` integer binding initialized from a constant (a literal or an
 * all-literal expression): its exact value, so a reference to it converts
 * implicitly wherever the constant would (StackValue.const_int).
 */
function const_int_of(
	declaration: string,
	decl: DeclarationNode,
	status: CheckStatus,
): bigint | undefined {
	if (declaration !== "const" || !decl.value) return undefined;
	const type = decl.type;
	if (!type || type.is_array || type.is_nullable || type.is_ref || !is_int_type(type.name)) {
		return undefined;
	}
	const value = fold_int_constant(decl.value, status);
	if (value === undefined) return undefined;
	// The binding holds the constant's bits read as its own type
	// (`const int c = 1 << 63` is negative), so a later reference converts
	// like that value, not the exact one.
	const info = get_built_in_type(type.name);
	const bits = info?.bits ?? 64;
	return info?.signed === false ? BigInt.asUintN(bits, value) : BigInt.asIntN(bits, value);
}

function extract_const_value(
	value: import("../nodes/BaseNode.ts").default | undefined,
): number | string | boolean | undefined {
	if (!value || value.node_type !== "value") return undefined;
	const vn = value as ValueNode;
	if (vn.value === "true") return true;
	if (vn.value === "false") return false;
	if (/^[+-]?\d+$/.test(vn.value)) return parseInt(vn.value, 10);
	if (/^[+-]?\d+\.\d+$/.test(vn.value)) return parseFloat(vn.value);
	return undefined;
}

/**
 * The revalidating swap value synthesized for a mv-DESTRUCTURING binding
 * (`var [mv a] = t`): a fresh default of the moved field's type. A string
 * swaps in an empty literal; a mv struct (List/Buffer/Map/...) swaps in
 * its no-argument constructor (type_args carried so `List<string>` swaps in
 * `List<string>()`). The zero/empty replacement makes the source field's own
 * cleanup a no-op instead of a double-free of the transferred buffer.
 *
 * A user mv struct whose constructor has REQUIRED parameters (e.g.
 * `Point(int x, int y)`) has no zero-argument form — a bare `Point()` fails
 * to check ("Parameters missing"), which (inside a cloned generic `#init`,
 * e.g. Map's variadic-pairs constructor) poisoned every program that merely
 * declared `Map<K, Point>`. For those, the zero-value arguments are
 * synthesized per parameter and the init whose parameter list is cheapest to
 * fill wins. A concrete struct with NO synthesizable empty value (a required
 * parameter that no zero literal can fill) swaps in a zeroed slot instead —
 * an `is_struct_zero` value node both backends materialize without a
 * constructor call — so the declaration checks instead of erroring.
 */
function synthesized_swap_value(
	field_type: Type,
	start: number,
	status: CheckStatus,
): import("../nodes/BaseNode.ts").default {
	if (field_type.name === "string") {
		return new ValueNode(start, '""', new Type("string"));
	}
	const constructor = new FunctionCallNode(start, field_type.name);
	constructor.type = new Type(field_type.name);
	if (field_type.type_args?.length) {
		constructor.type_args = field_type.type_args;
	}
	const empty_args = struct_empty_ctor_args(field_type, status, start);
	if (empty_args) {
		constructor.params = empty_args;
		return constructor;
	}
	// A CONCRETE value struct with no synthesizable constructor call (a
	// required parameter no zero literal can fill — a non-nullable Box, a
	// func/array-typed field without a default) swaps in a zeroed slot: the
	// `{0}` compound-literal treatment struct returns already have,
	// generalized to the checker-side swap. No user-constructible empty value
	// is fabricated — the zeroed slot's NULL heap words make the moved-from
	// owner's destroy a no-op, which is all the revalidation needs. Generic
	// containers keep the bare call (their own constructors are zero-argument
	// or variadic).
	const concrete =
		field_type.name && !field_type.is_array
			? structs_named(status.structs, field_type.name).findLast(
					(s) => !s.is_generic && !s.is_class && !s.is_simple_type,
				)
			: undefined;
	if (concrete) {
		const zero = new ValueNode(start, "0");
		zero.is_struct_zero = true;
		zero.type = new Type(field_type.name);
		if (field_type.type_args?.length) zero.type.type_args = field_type.type_args;
		return zero;
	}
	return constructor;
}

/**
 * Zero-value constructor arguments for `type` (a concrete struct), or
 * undefined when the struct has no synthesizable empty construction (a
 * generic container keeps the bare call — its constructor is already
 * zero-argument). Cycle-safe on self-referential shapes.
 */
function struct_empty_ctor_args(
	type: Type,
	status: CheckStatus,
	start: number,
	seen?: Set<string>,
): import("../nodes/BaseNode.ts").default[] | undefined {
	if (!type.name || type.is_array) return undefined;
	const struct = structs_named(status.structs, type.name).findLast(
		(s) => !s.is_generic && !s.is_class && !s.is_simple_type,
	);
	if (!struct) return undefined;
	const guard = seen ?? new Set<string>();
	if (guard.has(type.name)) return undefined;
	guard.add(type.name);
	let best: import("../nodes/BaseNode.ts").default[] | undefined;
	for (const init of struct.functions) {
		if (init.name !== "#init") continue;
		const self_offset = init.params[0]?.is_self_param ? 1 : 0;
		const args: import("../nodes/BaseNode.ts").default[] = [];
		let fillable = true;
		for (let i = self_offset; i < init.params.length; i++) {
			const param = init.params[i];
			// A variadic tail may be empty (Map's `...[TK, TV] pairs`); a
			// defaulted param is omitted exactly like a call site would.
			if (param.is_variadic || param.default_value) continue;
			const zero = zero_value_for_type(param.type, status, start, guard);
			if (!zero) {
				fillable = false;
				break;
			}
			args.push(zero);
		}
		if (fillable && (!best || args.length < best.length)) best = args;
	}
	guard.delete(type.name);
	return best;
}

/**
 * A compile-time "empty" value for a constructor parameter type: 0 / false /
 * '\0' / "" / null, a nested struct's empty constructor, or an enum's first
 * payload-free case. Undefined when no such literal exists (a non-nullable
 * class, a func- or array-typed parameter — the caller skips that overload).
 */
function zero_value_for_type(
	type: Type,
	status: CheckStatus,
	start: number,
	seen: Set<string>,
): import("../nodes/BaseNode.ts").default | undefined {
	if (type.is_nullable) return new ValueNode(start, "null");
	if (!type.name) return undefined;
	if (type.name === "string" && !type.is_array) {
		return new ValueNode(start, '""', new Type("string"));
	}
	if (type.name === "bool") return new ValueNode(start, "false", new Type("bool"));
	if (type.name === "char") return new ValueNode(start, "'\\0'", new Type("char"));
	if (is_scalar_type(type.name)) return new ValueNode(start, "0", new Type(type.name));
	// A class slot has no empty instance unless it is nullable (handled
	// above) — a non-nullable owner cannot be fabricated here.
	if (is_class_type(type.name, status)) return undefined;
	const empty_ctor = struct_empty_ctor_args(type, status, start, seen);
	if (empty_ctor) {
		const nested = new FunctionCallNode(start, type.name);
		nested.type = new Type(type.name);
		if (type.type_args?.length) nested.type_args = type.type_args;
		nested.params = empty_ctor;
		return nested;
	}
	// An enum's first payload-free case is a valid zero value (the rewritten
	// shorthand form the checker itself produces for `.Case`).
	const enum_node = status.enums.find((e) => e.name === type.name);
	const plain_case = enum_node?.cases.find((c) => c.params.length === 0);
	if (enum_node && plain_case) {
		const value = new ValueNode(
			start,
			`${enum_node.name}_${plain_case.name}`,
			new Type(enum_node.name),
		);
		value.is_enum_shorthand = true;
		return value;
	}
	return undefined;
}

function is_owning_value_struct(type: Type, status: CheckStatus): boolean {
	if (type.is_array || type.is_nullable || type.is_ref) return false;
	const name = type.type_args?.length ? mono_type_name(type) : type.name;
	const struct = structs_named(status.structs, name).at(-1);
	return !!struct?.is_owning && !struct.is_class && !struct.is_simple_type;
}

/**
 * Whether a destructuring binding's access targets the compiler-created
 * `_tuple_dst_N` temp (a non-simple destructuring RHS): the temp exists only
 * to feed the bindings and is never read again, so a mv field's
 * ownership transfer to the binding is INFERRED (a view binding would
 * dangle — the temp's cleanup frees its fields). (`is_destructure` itself
 * is cleared by the time the binding's mv-field check runs — the access
 * rewrite consumes it — so only the temp-name convention identifies this.)
 */
function af_is_destructure_temp(target_name: string): boolean {
	return !!target_name && target_name.startsWith("_tuple_dst_");
}

/** `var ref P q = p` names another variable, which has to hold a struct: anything
 *  else has no address to give. */
function check_spelled_ref(decl: DeclarationNode, status: CheckStatus): void {
	const { name, is_array } = decl.type;
	const has_address =
		is_array ||
		is_class_type(name, status) ||
		status.traits.some((t) => t.name === name) ||
		(decl.value!.node_type === "value" &&
			status.structs.some((s) => s.name === name && !s.is_simple_type));
	if (has_address || element_slot_load(decl.value, status)) return;
	add_error(
		status,
		"ref_to_copy",
		`'ref' can't alias this: only a variable that holds a struct, a Box or an element ('.at(i)') has an address to share --> use a plain binding, or change it where it is`,
		decl.start,
	);
}

/**
 * The source binding a `ref` alias names, or undefined when the initializer is
 * not an existing binding/alias/borrow. Mirrors the syntactic shape the
 * `class_alias_of` path has always recognized (STRUCT_PLAN_3 §A1): a bare
 * variable, a field/container-element access, or a method call that returns a
 * borrow (not a `mv out T` owned result). Constructors, fresh factory calls,
 * literals, and `null` produce owned/fresh values and are not aliases.
 */
function ref_alias_source_name(
	value: import("../nodes/BaseNode.ts").default | undefined,
): string | undefined {
	if (!value) return undefined;
	if (value.node_type === "value") {
		const name = (value as ValueNode).value;
		return name === "null" ? undefined : name;
	}
	if (value.node_type === "access") {
		const access = value as AccessNode;
		if (access.access.node_type === "access_func") {
			// A `mv out T` method returns a fresh owned value — not an alias.
			if ((access.access as AccessFunctionCallNode).owned_return) return undefined;
		}
		return value_from_value_node(value) || undefined;
	}
	return undefined;
}

/**
 * The name of an element read that returns a COPY of the slot rather than
 * borrowing it (`list.at_or_panic(i)`, `list.at_or(i, d)`) on a container
 * whose `.at(i)` borrows the slot — `ref` over one of those names `.at(i)`
 * instead of the Box advice.
 */
function element_copy_read_name(
	value: import("../nodes/BaseNode.ts").default | undefined,
	status: CheckStatus,
): string | undefined {
	if (!value || value.node_type !== "access") return undefined;
	const access = value as AccessNode;
	if (access.access.node_type !== "access_func") return undefined;
	const name = (access.access as AccessFunctionCallNode).name;
	if (name !== "at_or_panic" && name !== "at_or" && name !== "at_or_null") return undefined;
	// Only where `.at(i)` really borrows: the container is `SlotBorrowable`.
	const target_type = type_from_value_node(access.target, status);
	const container = status.structs.find(
		(s) => s.name === target_type.name || s.name === mono_type_name(target_type),
	);
	return container?.traits.includes("SlotBorrowable") ? name : undefined;
}

/**
 * The ELEMENT BORROW shape (docs/HANDLERS.md Stage 4): a ref-binding
 * initializer that is a container element read whose container exposes the
 * matching slot-borrow primitive. Two read spellings lower this way:
 *   - `container.at(i)`  → `slot_ptr(i)`   (the `List<T>` mono)
 *   - `map.get_or_panic(k)` → `get_ptr(k)` (the `Map<K, V>` mono — the
 *     trap-on-absent contract carries over verbatim, so the rewrite is
 *     semantics-preserving; plain `get` does NOT rewrite, because its
 *     zero-value-on-miss would become a wild pointer read)
 *   - `map.get_or_insert(k, f)` → `insert_ptr(k, f)` (inserts `f` on a
 *     miss, so the slot always exists)
 * Returns the inner AccessFunctionCallNode to rewrite, or undefined when
 * the initializer isn't an element load. Shared with the element-borrow
 * hoists (the for-of desugar in check_for_loop_node and the receiver temp
 * in check_access_node), which gate the same shape before stamping it.
 */
export function element_slot_load(
	value: import("../nodes/BaseNode.ts").default | undefined,
	status: CheckStatus,
): AccessFunctionCallNode | undefined {
	if (!value || value.node_type !== "access") return undefined;
	const access = value as AccessNode;
	if (access.access.node_type !== "access_func") return undefined;
	const call = access.access as AccessFunctionCallNode;
	// The `with` binding (`ref q = jobs.slot()`, synthesized by parse_with):
	// Locked<T>'s slot address, bound in place like an element borrow.
	if (call.is_with_slot) return call;
	// A hash table's filled slot (`for [k, v] of m`, desugar_slot_walk).
	if (call.is_slot_walk) return call;
	if (call.params.length !== (call.name === "get_or_insert" ? 2 : 1)) return undefined;
	if (call.name !== "at" && call.name !== "get_or_panic" && call.name !== "get_or_insert") {
		return undefined;
	}
	// A container that conforms to the element-borrow trait: `at` needs
	// `SlotBorrowable` (List, StableList, LinkedList, Tree, Graph) and
	// `get_or_panic` / `get_or_insert` need `KeyBorrowable` (Map). Both traits are internal
	// to System, so a user struct never opts in: its `at` is an ordinary
	// call.
	const target_type = type_from_value_node(access.target, status);
	const container = status.structs.find(
		(s) => s.name === target_type.name || s.name === mono_type_name(target_type),
	);
	const trait = call.name === "at" ? "SlotBorrowable" : "KeyBorrowable";
	if (!container?.traits.includes(trait)) return undefined;
	return call;
}

/** The slot-borrow primitive a read spelling lowers to. */
export function slot_load_primitive(call: AccessFunctionCallNode): string {
	if (call.is_with_slot) return call.name;
	switch (call.name) {
		case "at":
			return "slot_ptr";
		case "get_or_insert":
			return "insert_ptr";
		case "key_at":
			return "key_ptr";
		case "value_at":
			return "value_ptr";
		default:
			return "get_ptr";
	}
}

/**
 * Binding an existing fixed-size array to a new name copies it (SPEC, "Copies,
 * Moves and Borrows"): `var b = a` (or `= h.xs`) then `b.set(…)` must leave
 * `a` alone. The backends bind the same storage, so the initializer becomes
 * `a.copy()` — an owned heap copy, freed at scope exit — and the binding keeps
 * the source's fixed-length type, so its index proofs still hold. Strings
 * (which own their bytes) and nested arrays keep their own rules; `view` and
 * `ref` bindings borrow, and `mv` transfers.
 */
function copy_stack_array_binding(decl: DeclarationNode, status: CheckStatus): void {
	const value = decl.value;
	if (!value || value.is_moved) return;
	if (decl.declaration !== "const" && decl.declaration !== "var") return;
	if (decl.type.is_view || decl.type.is_ref) return;
	if (!is_place(value)) return;
	const t = type_from_value_node(value, status);
	if (!t?.is_array || t.storage_kind !== "stack_array" || t.elem) return;
	if (t.is_view || t.is_ref || t.is_nullable_array) return;
	if (t.name === "string") return;
	const copy = new AccessNode(value.start, value, new AccessFunctionCallNode(value.start, "copy"));
	if (!check_node(copy, status)) return;
	decl.value = copy;
	if (!decl.type.name) decl.type = clone_type(t);
}

/**
 * Binding an existing heap array to a new name creates a new owner, which
 * must be spelled (SPEC, "Copies, Moves and Borrows"): `mv q` transfers it,
 * `q.copy()` duplicates it. A bare `const w = q` would share the buffer
 * (both owners free it), so it is rejected. `view` / `ref` bindings borrow.
 */
function check_heap_array_binding(decl: DeclarationNode, status: CheckStatus): boolean {
	if (decl.declaration !== "const" && decl.declaration !== "var") return true;
	if (decl.type.is_view || decl.type.is_ref) return true;
	// A branch's arms each bind the new name (`if c -> q else -> make()`).
	const flow = decl.value ? ungroup(decl.value) : undefined;
	const value = flow && is_branch_expression(flow) ? shared_array_arm(flow, status) : decl.value;
	if (!value || value.node_type !== "value" || value.is_moved) return true;
	const name = (value as ValueNode).value;
	const sv = status.values.findLast((v) => v.name === name);
	const t = sv?.type;
	if (!t || t.storage_kind !== "heap_array" || t.is_ref || t.is_view) return true;
	const copy = t.is_nullable_array ? `${name}?.copy()` : `${name}.copy()`;
	add_error(
		status,
		"binding_shares_buffer",
		`Binding '${name}' to '${decl.name}' would share its buffer --> transfer it with \`mv ${name}\`, or bind a copy (\`${copy}\`)`,
		value.start,
	);
	return false;
}

/**
 * The expression a declaration's value borrows through: the value itself, or,
 * for a generic-unwrap read of a hoisted call (`_unwrap_N.value`,
 * generic_arg_wrap), the call the temp holds.
 */
function generic_unwrap_source(value: BaseNode): BaseNode {
	if (value.node_type !== "access") return value;
	const access = value as AccessNode;
	if (access.access.node_type !== "access_field") return value;
	if (!(access.access as AccessFieldNode).generic_unwrap) return value;
	return (access.target as ValueNode).unwrap_source ?? value;
}

/**
 * The inferred form of the reassigned-array rule (`var b = [1, 2, 3]`, then
 * `b = grow(n)`): a literal-initialized `var` array that the function later
 * assigns as a whole is a heap array, not fixed storage of the literal's
 * length.
 */
function promote_reassigned_array(decl: DeclarationNode, status: CheckStatus): void {
	// A `T[]` call result has no fixed length, and the local owns its buffer:
	// a heap array like a declared `Array<T>`, reassigned or not, so a bare
	// second binding is refused (check_heap_array_binding).
	const value = decl.value ? ungroup(decl.value) : undefined;
	const is_call =
		value?.node_type === "func_call" ||
		(value?.node_type === "access" && (value as AccessNode).access.node_type === "access_func");
	if (
		is_call &&
		(decl.declaration === "var" || decl.declaration === "const") &&
		decl.type.storage_kind === "stack_array" &&
		!decl.type.length &&
		!decl.type.elem &&
		!decl.type.is_view &&
		!decl.type.is_ref &&
		status.current_function
	) {
		decl.type = clone_type(decl.type);
		decl.type.storage_kind = "heap_array";
		return;
	}
	if (
		decl.value?.node_type !== "array" ||
		decl.type.storage_kind !== "stack_array" ||
		decl.type.elem ||
		!status.current_function
	) {
		return;
	}
	// aarch64 keeps fixed array storage in 8-byte slots (or a struct's
	// size), which an enum carrying payloads doesn't fit; its heap arrays
	// size their elements, so a literal of such enums is one.
	const payload_enum_elements =
		status.arch === "aarch64" &&
		status.enums.some((e) => e.name === decl.type.name && e.has_associated_data);
	if (
		!payload_enum_elements &&
		(decl.declaration !== "var" ||
			!reassigned_with_other_length(status.current_function, decl, false))
	) {
		return;
	}
	decl.type = clone_type(decl.type);
	decl.type.storage_kind = "heap_array";
	// A reassigned array's length varies; a literal that is only stored on
	// the heap keeps the length it was written with.
	if (!payload_enum_elements) decl.type.length = undefined;
	decl.is_heap_array_literal = true;
}

/** A declaration initializer rewritten to a slot-address primitive. */
function is_slot_load_value(value: BaseNode | undefined): boolean {
	if (value?.node_type !== "access") return false;
	const access = (value as AccessNode).access;
	return (
		access.node_type === "access_func" &&
		(access as AccessFunctionCallNode).is_element_slot_load === true
	);
}

/** The `with` binding's initializer (`target.slot()`, parse_with). */
function is_slot_walk_value(value: BaseNode | undefined): boolean {
	if (value?.node_type !== "access") return false;
	const access = (value as AccessNode).access;
	return (
		access.node_type === "access_func" && (access as AccessFunctionCallNode).is_slot_walk === true
	);
}

function is_with_slot_value(value: BaseNode | undefined): boolean {
	if (value?.node_type !== "access") return false;
	const access = (value as AccessNode).access;
	return (
		access.node_type === "access_func" && (access as AccessFunctionCallNode).is_with_slot === true
	);
}

/** The first arm of a branch (nested branches included) that reads an
 *  existing heap array without `mv`, which would share its buffer. */
function shared_array_arm(flow: BaseNode, status: CheckStatus): BaseNode | undefined {
	for (const arm of collect_expression_branch_values(flow) as BaseNode[]) {
		const v = ungroup(arm);
		if (is_branch_expression(v)) {
			const inner = shared_array_arm(v, status);
			if (inner) return inner;
			continue;
		}
		if (v.node_type !== "value" || v.is_moved) continue;
		const t = status.values.findLast((sv) => sv.name === (v as ValueNode).value)?.type;
		if (t?.storage_kind === "heap_array" && !t.is_ref && !t.is_view) return v;
	}
	return undefined;
}
