import emit_field_overrides, {
	has_field_overrides,
	hoist_field_overrides,
} from "../build/emit_field_overrides.ts";
import { is_branch_expression, uniform_branch_conformer } from "../build_common/branching_join.ts";
import {
	is_normalized_struct_call,
	record_call_init_string_fields,
} from "../build_common/call_init_string_fields.ts";
import record_ctor_heap_default_fields from "../build_common/ctor_heap_default_fields.ts";
import { override_displaced_string_fields } from "../build_common/ctor_return_owned.ts";
import {
	field_load_deep_copy,
	is_pure_borrow_element_load,
	struct_needs_auto_destroy,
} from "../build_common/destroy_analysis.ts";
import fold_string_const from "../build_common/fold_string_const.ts";
import { direct_string_fields, owns_strings_uniformly } from "../build_common/has_string_fields.ts";
import {
	c_field_path_spelling,
	in_place_field_path_owners,
	in_place_field_path_root_struct_name,
} from "../build_common/in_place_push.ts";
import { mono_type_name, resolve_struct_type } from "../build_common/mono_name.ts";
import { moved_enum, moved_enum_swap } from "../build_common/moved_enum.ts";
import { has_null_chain } from "../build_common/null_chain.ts";
import { nullable_branch_join, split_nullable_join } from "../build_common/nullable_join.ts";
import { call_result_type, is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import { has_flag_name, is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import {
	is_borrow_accessor_carrier,
	call_returns_borrow,
	drop_taken_temp,
	is_producer_call,
	is_string_borrow,
} from "../build_common/string_return_analysis.ts";
import {
	collect_expression_branch_values,
	is_owned_string_branch_value,
	match_arms_alias_payload_yields,
} from "../build_common/string_return_analysis.ts";
import { superseded_param_temp_names } from "../build_common/temp_anchor_consolidation.ts";
import {
	tuple_local_owned_fields,
	tuple_owned_paths,
	tuple_store_copies,
	tuple_string_paths,
} from "../build_common/tuple_join_copies.ts";
import tuple_return_owned_element from "../build_common/tuple_return_owned_element.ts";
import { move_on_last_use_enabled } from "../check/utils/last_use.ts";
import type { NirExpr } from "../nir/nir.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import AnonStructNode from "../nodes/AnonStructNode.ts";
import ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import { clone_type } from "../nodes/clone_node.ts";
import DeclarationNode, {
	closure_needs_flag,
	owns_its_closures,
} from "../nodes/DeclarationNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import RangeNode from "../nodes/RangeNode.ts";
import StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import build_array_values_node from "./build_array_values_node.ts";
import {
	nullable_value_flag_expr,
	recorded_tuple_fields,
	release_moved_heap_array,
	release_tuple_donor,
	string_var_owns_heap,
} from "./build_assignment_node.ts";
import { struct_needs_destroy_by_name } from "./build_auto_free.ts";
import { pointer_element_c_type } from "./build_index_node.ts";
import build_node from "./build_node.ts";
import { is_owned_heap_temp } from "./build_operation_node.ts";
import build_range_node, { evaluate_constant } from "./build_range_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { emit_expr_from_nir, nir_array_elements } from "./emit_nir.ts";
import array_elem_c_type from "./utils/array_elem_c_type.ts";
import build_lambda_value from "./utils/build_lambda_value.ts";
import c_function_name from "./utils/c_function_name.ts";
import { find_decl_in_c_scopes, splice_decl_from_c_scopes } from "./utils/c_scope.ts";
import c_type from "./utils/c_type.ts";
import { ensure_closure_runtime, materialize_func_value } from "./utils/closure.ts";
import { begin_code_scratch, end_code_scratch } from "./utils/code_scratch.ts";
import emit_allocations from "./utils/emit_allocations.ts";
import mv_owns_flag_decl from "./utils/mv_owns_flag.ts";
import { emit_string_global_store } from "./utils/string_global.ts";
import { try_emit_boxed_trait_arg_c } from "./utils/trait_box.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import { c_materialize_view_string, c_view_string_arg, is_view_value } from "./utils/view_value.ts";

/**
 * Emit a declaration INITIALIZER expression. Under NIR-driven emission the
 * lowered `NirExpr` rides in and descends through `emit_expr_from_nir` (the
 * expression seam); without one — or if the lowered expr doesn't carry this
 * exact AST node (from_ast is 1:1, so that can't happen) — it is exactly the
 * historical `build_node(value)`. Every semantic decision (type routing,
 * ownership marks, strdup rules, view materialization) stays on the AST node
 * in the builder.
 */
function emit_init_value(
	value: BaseNode,
	nir: NirExpr | null | undefined,
	status: BuildStatus,
): void {
	if (nir && nir.node === value) {
		emit_expr_from_nir(nir, status);
		return;
	}
	build_node(value, status);
}

/**
 * The declaration SWAP replacement (`var X b = mv obj.field swap <rep>`) —
 * the expression-seam version of the historical `build_node(swap)`. Both
 * backends build it in VALUE position; the surrounding statement tail is
 * handled by the caller, so no newline normalization happens here.
 */
function emit_swap_value(
	swap: BaseNode,
	nir: NirExpr | null | undefined,
	status: BuildStatus,
): void {
	if (nir && nir.node === swap) {
		emit_expr_from_nir(nir, status);
		return;
	}
	build_node(swap, status);
}

/**
 * The statements that detach a borrowed owning-struct binding's string fields
 * (`<name>.<path> = nomen_str_dup(...)`), so the binding owns copies its
 * scope-exit destroy frees: direct plain strings plus, recursively, nested
 * owning struct fields (a nested nullable field is flag-guarded).
 */
function borrow_string_dup_lines(
	s: StructNode,
	prefix: string,
	safe_name: string,
	status: BuildStatus,
	guard?: string,
): string[] {
	const lines: string[] = [];
	for (const field of s.fields) {
		if (field.type.is_ref || field.type.is_view || field.type.is_array) continue;
		const path = prefix ? `${prefix}.${field.name}` : field.name;
		const lhs = `${safe_name}.${path}`;
		if (field.type.name === "string") {
			lines.push(
				field.type.is_nullable
					? `${lhs} = ${lhs}.ptr ? nomen_str_dup(${lhs}) : ${lhs};\n`
					: `${lhs} = nomen_str_dup(${lhs});\n`,
			);
			continue;
		}
		const field_struct = resolve_struct_type(field.type, status);
		if (!field_struct || field_struct.is_class) continue;
		// The mv load_T deep-copy (field_load_deep_copy) already
		// replaced this field with an independent
		// `<Inner>_copy` — its strings are heap bytes the
		// binding owns outright; strdup'ing again would
		// orphan the first copy (a per-binding leak). The load skips a
		// nullable field, so that one still detaches here.
		if (!field.type.is_nullable && field_load_deep_copy(field_struct, status)) continue;
		if (!owns_strings_uniformly(field_struct)) continue;
		const nested_guard = is_nullable_struct_type(field.type, status) ? `${lhs}_has` : undefined;
		lines.push(...borrow_string_dup_lines(field_struct, path, safe_name, status, nested_guard));
	}
	if (!lines.length) return [];
	return guard ? [`if (${guard}) {\n`, ...lines, `}\n`] : lines;
}

export default function build_declaration_node(
	node: DeclarationNode,
	status: BuildStatus,
	nir_init?: NirExpr | null,
	nir_swap?: NirExpr | null,
) {
	// A root `var string` global: its storage is declared at file scope;
	// main's prologue stores the initial value (string_global.ts).
	if (node.is_module_init && node.value && status.string_globals?.has(node.name)) {
		emit_string_global_store(node.name, node.value, status);
		return;
	}
	if (node.value) drop_taken_temp(node.value, status);
	// The ref sets are per function and keyed by name: a `ref def` bound in
	// a loop body stayed in them, so a later plain `const def` was emitted as
	// a pointer (`def->tag` on a struct value in C, a garbage deref on
	// aarch64). A non-ref declaration takes the name back; a ref one re-adds
	// it while it's built.
	if (!node.is_ref_binding && !node.type?.is_ref) {
		for (const name of [node.name, c_function_name(node.name)]) {
			status.function_ref_params?.delete(name);
			status.ref_local_vars?.delete(name);
		}
	}
	// So do the array and instance sets, for a local that shadows another type.
	status.class_vars?.delete(node.name);
	status.heap_array_vars?.delete(node.name);
	status.stack_array_vars?.delete(node.name);
	status.stack_array_lengths?.delete(node.name);
	// A mono method clone is never re-checked: an inferred local whose type
	// the generic check left unfilled takes it from the initializer's
	// stamped node types (`const cap = self.keys.cap` in a `Map<TK, TV>`
	// method), or the C declaration would come out with no type.
	if (!node.type?.name && node.value && !node.func_params && !node.type?.is_view) {
		const inferred = type_from_value_node(node.value);
		if (inferred?.name) node.type = clone_type(inferred);
	}
	const join = node.swap ? undefined : nullable_branch_join(node.type, node.value, status);
	if (join) {
		const [declaration, store] = split_nullable_join(node, join);
		build_declaration(declaration, status);
		status.code += ";\n";
		build_node(store, status);
		status.code += ";\n";
		return;
	}
	build_declaration(node, status, nir_init, nir_swap);
	const swap_store = moved_enum_swap(node, status);
	if (swap_store) {
		status.code += ";\n";
		build_node(swap_store, status);
	}
	// An owning binding of an element read (`const s = a.at(0)` over `mv`
	// structs, checker-stamped): the initializer left a bitwise image of the
	// slot, which the binding must not own — replace it with a deep copy.
	if (node.copy_on_bind && !node.is_ref_binding) {
		const struct_name = mono_type_name(node.type);
		const safe_name = c_function_name(node.name);
		// The caller terminates the declaration: close it first.
		status.code += `;\n${safe_name} = ${struct_name}_copy(&${safe_name})`;
	}
}

function build_declaration(
	node: DeclarationNode,
	status: BuildStatus,
	nir_init?: NirExpr | null,
	nir_swap?: NirExpr | null,
) {
	// A `var _ = <expr>` discard of a VOID expression (a value-less result
	// propagation such as `close()!`) has nothing to bind — emit the
	// expression as a statement.
	if (node.type?.name === "void" && node.value) {
		build_node(node.value, status);
		status.code += "\n";
		return;
	}

	// In-place push, donor form: the checker stamped this binding because the
	// immediately following statement is `items.push(mv <name>)` and the
	// binding has no other use — construct the initializer's result directly
	// into the container's fresh slot and materialize nothing for the
	// binding: no C declaration, no scope-frame registration, no auto-free
	// record, no binding-site string-field records (the slot owns the
	// bytes; the push supplies the length bump). Falls through when the
	// shape changed under us.
	if (node.in_place_push_slot && node.value?.node_type === "func_call") {
		const recv_type = type_from_value_node(node.value);
		const stamp = node.in_place_push_slot;
		// A field-path receiver spells through the stamp's root plus hops —
		// the same resolution the push-side bump performs, so an
		// unresolvable path falls back to the ordinary declaration (and the
		// ordinary push) on both sides together.
		let recv_c: string | undefined = c_function_name(stamp.receiver);
		if (stamp.receiver_field_path?.length) {
			recv_c = undefined;
			const root_struct = in_place_field_path_root_struct_name(status, stamp.receiver);
			const walk = root_struct
				? in_place_field_path_owners(root_struct, stamp.receiver_field_path, status.structs)
				: undefined;
			if (walk) {
				recv_c = c_field_path_spelling(
					c_function_name(stamp.receiver),
					stamp.receiver_field_path,
					walk.class_hops,
					status.function_ref_params?.has(stamp.receiver) ?? false,
				);
			}
		}
		if (recv_type?.name && recv_c) {
			const list_mono = `${stamp.container}_${recv_type.name}`;
			const elem_c = recv_type.name === "string" ? "nomen_string" : `struct ${recv_type.name}`;
			status.code += `${c_function_name(`${list_mono}_reserve`)}(&${recv_c}, 1L);\n`;
			// The container's raw append-slot primitive is the LHS — the same
			// contract for every container.
			status.code += `*( ${elem_c}*)(unsigned long long)${c_function_name(`${list_mono}_append_slot_ptr`)}(&${recv_c}) = `;
			build_node(node.value, status);
			status.code += ";\n";
			return;
		}
	}
	// BASE↔CASE enum conversion (PERF_PLAN item 13(3)) — the declaration
	// mirror of the assignment conversion: declare the base/case slot, build
	// the value into a temp of its own type, copy the CASE-SIZE prefix (the
	// case mono's layout — tag + its payload — is a byte-prefix of the
	// parent's), and move-zero the temp so exactly one owner remains. A
	// `base_to_case` copy is gated on the runtime tag check (the value may
	// carry another variant — panic like at_or_panic on mismatch). The slot
	// registers normally below-scope (the enum auto-free walk is tag-guarded
	// and keys on the declared type), so payload teardown is unchanged.
	// Function scope only: the temp + block shape needs a frame.
	if (
		node.enum_case_conversion &&
		node.value &&
		status.current_function &&
		!node.type.is_array &&
		!node.type.is_nullable
	) {
		const src_type = type_from_value_node(node.value);
		const src_c = src_type?.name ? c_type(src_type.name) : undefined;
		const dst_c = c_type(node.type.name);
		if (src_c) {
			const id = (status.label_counter = (status.label_counter ?? 0) + 1);
			const temp = `_cconv_${id}`;
			const safe_name = c_function_name(node.name);
			status.code += `${dst_c} ${safe_name};\n{\n${src_c} ${temp} = `;
			emit_init_value(node.value, nir_init, status);
			status.code += `;\n`;
			status.code += `memcpy(&${safe_name}, &${temp}, sizeof(${src_c}));\n`;
			status.code += `memset(&${temp}, 0, sizeof(${src_c}));\n}\n`;
			status.scoped_declarations.push(node);
			if (!status.c_field_override_depth) status.c_stmt_ends_block = true;
			return;
		}
	}
	// Return-side NRVO: the checker stamped this binding as the
	// sole escape of a value-struct-returning function — construct the
	// initializer directly into the function's `_return_val` slot (the
	// return emits `return _return_val;` alone) and materialize nothing for
	// the binding. Falls through when the shape changed under us.
	if (node.nrvo_sret && node.value) {
		const recv_type = mono_type_name(node.type);
		status.code += `struct ${recv_type} _return_val = `;
		build_node(node.value, status);
		status.code += ";\n";
		return;
	}
	// Evaluate override values into temporaries before the base lands in the
	// destination (see hoist_field_overrides).
	hoist_field_overrides(node.value, build_node, status, ";\n", node.name);

	// Substitute a top-level non-primitive `const` reference (e.g.
	// `var LayoutParams p = DEFAULT_PARAMS`) with the const's initializer —
	// the same substitution the aarch64 declaration path performs. Without
	// it, named-field overrides on the const's literal (`[ grow = 0,
	// shrink = 1, … ]`) never reach `emit_field_overrides` below, because
	// `has_field_overrides` sees a bare value node. (Historically masked:
	// an aarch64 build of the same AST mutated `node.value` first, and the
	// C build reused the mutated tree. Per-target checks give each backend
	// a fresh AST, so the C path needs its own substitution.)
	if (node.value?.node_type === "value") {
		const inlined = status.top_level_consts?.get((node.value as ValueNode).value);
		if (inlined?.value) {
			node.value = fold_string_const(inlined, status.top_level_consts!) ?? inlined.value;
		}
	}
	// TODO: malloc() if it's on the heap

	// Function type declaration (explicit `var func (...) f = ...` or inferred
	// `var f = Console.write` where the checker resolved the type to "func"
	// with func_params/func_return_type on node.type).
	if (node.func_params || node.type.name === "func") {
		build_function_type_declaration(node, status);
		return;
	}

	// HACK: Move the array part of a declaration after the variable name if applicable
	// If it's an array of traits, make it contain pointers
	if (
		node.type.is_array &&
		status.traits.find((t) => t.name === node.type.name) &&
		node.value &&
		node.value.node_type === "array"
	) {
		const array_values = node.value as ArrayValuesNode;
		// Support GCC by defining vars first
		const variables: string[] = [];
		let i = 1;
		const nir_elems = nir_array_elements(nir_init, array_values);
		for (let value of array_values.values) {
			const var_type = type_from_value_node(value);
			const var_name = `_${node.name}_${i}`;
			// STRUCT_PLAN_3 B4: a value-struct conformer element BOXES — the
			// element temps become trait-typed declarations, so the B4
			// declaration path emits the heap handle (vtable at offset 0)
			// and registers it for `<Trait>_destroy` + free at scope exit.
			const elem_struct = var_type?.name
				? status.structs.find(
						(st) => st.name === var_type.name && !st.is_simple_type && !st.is_class,
					)
				: undefined;
			if (elem_struct && status.traits.find((t) => t.name === node.type.name)) {
				const trait_type = new Type(node.type.name);
				build_declaration_node(
					new DeclarationNode(
						node.start,
						node.visibility,
						node.declaration,
						var_name,
						trait_type,
						value,
					),
					status,
					nir_elems?.[i - 1],
				);
				// The box IS the pointer: it enters the array without `&`.
				// Its teardown reads the slot, which `.set` may repoint.
				const box_decl = status.scoped_declarations.find((d) => d.name === var_name);
				if (box_decl?.trait_class_trait) box_decl.trait_slot_lvalue = `${node.name}[${i - 1}]`;
				variables.push(var_name);
				i += 1;
				continue;
			}
			status.scoped_declarations.push(
				new DeclarationNode(node.start, node.visibility, node.declaration, var_name, var_type),
			);
			// HACK:
			status.code += `${c_type(var_type.name)} ${var_name} = `;
			emit_init_value(value, nir_elems?.[i - 1], status);
			status.code += ";\n";
			i += 1;
			variables.push(`&${var_name}`);
		}

		// Then build the array
		status.code += `void *${c_function_name(node.name)}[`;
		if (node.type.length) {
			build_node(node.type.length, status);
		}
		status.code += `] = {${variables.join(", ")}}`;
	} else {
		const safe_name = c_function_name(node.name);
		// A TUPLE variable (`var pair = make()` / `var pair = [mv s, 42]`)
		// owns the heap string fields of the returned/built tuple: record
		// them so scope-exit auto_free frees each `pair._N.ptr`. The
		// destructuring temp (`_tuple_dst_N`) is excluded — its bindings take
		// the fields over (and free them) instead. A tuple-returning CALL is
		// normalized at its return (every string field heap-owned); a tuple
		// LITERAL records only the fields whose elements already own heap
		// (a transferred heap local, a fresh non-borrow expression) — the
		// rest alias rodata/borrows and must not be freed.
		// A `!!` join is owned field by field (build_operation_node.ts).
		const init_is_join =
			node.value?.node_type === "op" && (node.value as OperationNode).op === "!!";
		// A tuple local that owns every string field (one assigned later, or
		// a branch's join target): copy what the initializer doesn't hand
		// over once it's stored (a branch's arms copy for themselves).
		const owned_fields = tuple_local_owned_fields(node, status);
		if (owned_fields) {
			const copies = tuple_store_copies(
				node.value!,
				owned_fields,
				status.heap_strings,
				(name) => recorded_tuple_fields(status, name),
				true,
			);
			if (copies.length) {
				if (!status.pending_mv_owns_sets) status.pending_mv_owns_sets = [];
				for (const f of copies) {
					status.pending_mv_owns_sets.push(`${safe_name}.${f} = nomen_str_dup(${safe_name}.${f});`);
				}
			}
			release_tuple_donor(node.value!, status);
			if (!status.heap_string_fields) status.heap_string_fields = new Set();
			for (const f of owned_fields) status.heap_string_fields.add(`${node.name}.${f}`);
		} else if (
			node.type.name?.startsWith("_Tuple_") &&
			!node.name.startsWith("_tuple_dst_") &&
			init_is_join
		) {
			for (const path of tuple_string_paths(node.type.name, status)) {
				if (!status.heap_string_fields) status.heap_string_fields = new Set();
				status.heap_string_fields.add(`${node.name}.${path}`);
			}
		} else if (
			node.type.name?.startsWith("_Tuple_") &&
			!node.name.startsWith("_tuple_dst_") &&
			(node.value?.node_type === "func_call" ||
				(node.value?.node_type === "access" && is_producer_call(node.value)))
		) {
			const tuple_call = node.value as FunctionCallNode;
			const tuple_struct = status.structs.find(
				(st) => st.name === node.type.name && !st.is_simple_type,
			);
			// A method's tuple result is owned like a free call's (a hoisted
			// `_param_N = t.take()` included).
			const init_is_tuple_call =
				node.value.node_type === "access" ||
				(!String(tuple_call.name ?? "").startsWith("_Tuple_") &&
					!!tuple_call.type?.name?.startsWith("_Tuple_"));
			const init_is_tuple_literal = String(tuple_call.name ?? "").startsWith("_Tuple_");
			// Nested tuples own their strings path by path (`pair._0._1`).
			const paths = tuple_struct ? tuple_string_paths(tuple_struct.name, status) : [];
			const owned = init_is_tuple_call
				? paths
				: init_is_tuple_literal
					? tuple_owned_paths(tuple_call, paths, status.heap_strings)
					: [];
			for (const path of owned) {
				if (!status.heap_string_fields) status.heap_string_fields = new Set();
				status.heap_string_fields.add(`${node.name}.${path}`);
			}
		}
		// A destructured STRING binding off a tuple temp whose element was
		// moved into it (explicitly, or inferred at last use) OWNS the
		// transferred buffer: register it as an owned heap string so scope
		// exit frees it, and mark the access moved so auto_free's
		// destructured-view skip does not strand the buffer. The temp never
		// frees its string fields — the transfer handed ownership here.
		if (
			node.declaration === "var" &&
			node.type.name === "string" &&
			!node.type.is_array &&
			(node as unknown as { value?: BaseNode }).value?.node_type === "access" &&
			((node as unknown as { value: AccessNode }).value as AccessNode).access.node_type ===
				"access_field" &&
			((node as unknown as { value: AccessNode }).value as AccessNode).target.node_type ===
				"value" &&
			String(
				(((node as unknown as { value: AccessNode }).value as AccessNode).target as ValueNode)
					.value ?? "",
			).startsWith("_tuple_dst_")
		) {
			const tuple_binding_value = (node as unknown as { value: AccessNode }).value as AccessNode;
			const temp_name = String((tuple_binding_value.target as ValueNode).value);
			const temp_decl = status.scoped_declarations.findLast((d) => d.name === temp_name);
			const temp_init = temp_decl?.value as FunctionCallNode | undefined;
			const m = /^_(\d+)$/.exec(String((tuple_binding_value.access as AccessFieldNode).name ?? ""));
			// A tuple-returning CALL (`var [a, n] = make()`): the callee's
			// return-boundary normalization makes every string field
			// heap-owned, so this binding takes ownership uniformly (raw pair,
			// freed at scope exit) — no per-element information needed across
			// the call. The literal-shaped temp (`[mv s, 42]`, init named
			// `_Tuple_..._init`) keeps the per-element rule below.
			const temp_is_tuple_call =
				temp_init?.node_type === "func_call" &&
				!String((temp_init as FunctionCallNode).name ?? "").startsWith("_Tuple_") &&
				!!(temp_init as FunctionCallNode).type?.name?.startsWith("_Tuple_");
			if (temp_is_tuple_call) {
				if (!status.heap_strings) status.heap_strings = new Set();
				status.heap_strings.add(node.name);
				tuple_binding_value.is_moved = true;
			} else if (temp_init?.type?.name?.startsWith("_Tuple_") && m) {
				const param = temp_init.params[parseInt(m[1], 10)] as ValueNode | undefined;
				if (param?.node_type === "value" && param.is_moved) {
					if (!status.heap_strings) status.heap_strings = new Set();
					status.heap_strings.add(node.name);
					tuple_binding_value.is_moved = true;
				} else if (param && !tuple_return_owned_element(param, status.heap_strings, true)) {
					node.c_string_view_binding = true;
				}
			}
		}
		// A destructured TUPLE binding (`const [p, w] = f()`, `p` a nested
		// tuple) owns the strings its element hands over: every path off a
		// call's or a `!!` join's result (both own all of theirs), and off a
		// literal what its element owned. The temp never frees its fields.
		if (
			(node.declaration === "var" || node.declaration === "const") &&
			node.type.name?.startsWith("_Tuple_") &&
			!node.type.is_array &&
			node.value?.node_type === "access" &&
			(node.value as AccessNode).access.node_type === "access_field" &&
			(node.value as AccessNode).target.node_type === "value" &&
			String(((node.value as AccessNode).target as ValueNode).value ?? "").startsWith("_tuple_dst_")
		) {
			const access = node.value as AccessNode;
			const temp_name = String((access.target as ValueNode).value);
			const temp_init = status.scoped_declarations.findLast((d) => d.name === temp_name)?.value;
			const m = /^_(\d+)$/.exec(String((access.access as AccessFieldNode).name ?? ""));
			const paths = tuple_string_paths(node.type.name, status);
			let owned: string[] = [];
			if (temp_init?.node_type === "op" && (temp_init as OperationNode).op === "!!") {
				owned = paths;
			} else if (temp_init?.node_type === "func_call" && m) {
				const call = temp_init as FunctionCallNode;
				if (!String(call.name ?? "").startsWith("_Tuple_")) {
					owned = call.type?.name?.startsWith("_Tuple_") ? paths : [];
				} else {
					const element = call.params[parseInt(m[1], 10)];
					owned = element ? tuple_owned_paths(element, paths, status.heap_strings) : [];
				}
			}
			for (const path of owned) {
				if (!status.heap_string_fields) status.heap_string_fields = new Set();
				status.heap_string_fields.add(`${node.name}.${path}`);
			}
		}
		const mono_name = mono_type_name(node.type);
		// A `view T` local is a (ptr, len) slice, never a `T` value.
		const mono_struct = node.type.is_view
			? undefined
			: status.structs.find((s) => s.name === mono_name && !s.is_simple_type && !s.is_generic);
		// (A heap `Array<Box<T>>` is named by its element: it is not a class.
		// A fixed-length stack array of class handles keeps the class path.)
		const is_class_type =
			!!mono_struct?.is_class &&
			!(node.type.is_array && (node.type.storage_kind === "heap_array" || !node.type.length));
		// A trait-typed local holds a concrete struct value (the initializer's
		// actual type). Declare it with the concrete struct's C type so the
		// by-value storage has the correct layout for vtable dispatch and the
		// generated field accessors (`get_<Concrete>_<field>` expect a
		// `struct Concrete *`). The Nomen type remains the trait (stored in
		// variable_types) so accesses are recognized as trait dispatch.
		let concrete_struct_name = "";
		const storage_is_trait_concrete =
			!mono_struct && !!status.traits.find((t) => t.name === node.type.name) && !!node.value;
		if (storage_is_trait_concrete && node.value) {
			const val_type = type_from_value_node(node.value);
			// A generic conformer (`Thread<int>`) is its specialized struct.
			const val_name = val_type?.name ? mono_type_name(val_type) : undefined;
			const val_struct = status.structs.find(
				(s) => s.name === val_name && !s.is_simple_type && !s.is_generic,
			);
			if (val_struct) {
				concrete_struct_name = val_struct.name;
			} else if (node.value.node_type === "value") {
				// `var Rule r2 = r` — a copy of another trait slot: the source's
				// declaration carries its concrete backing (value-struct inline
				// storage). The class-backed source case is handled by its own
				// branch below (the copy becomes a pointer alias).
				const src_hit = find_decl_in_c_scopes(status, (node.value as ValueNode).value);
				const src_concrete = src_hit
					? src_hit.frame[src_hit.index].trait_concrete_struct
					: undefined;
				if (src_concrete) {
					concrete_struct_name = src_concrete;
				}
			}
		}
		// A trait-typed local whose concrete storage is a `class` holds a
		// pointer to the heap-allocated instance (not the inline struct).
		// Declare it as `void *` so it can be reassigned to any other class
		// conforming to the same trait. The vtable dispatch and field access
		// read through the stored pointer (the local is tracked in
		// class_vars so build_vtable_target passes it by value, not &name).
		// Scope-exit and reassignment reclaim via the trait's
		// `<Trait>_destroy` shim + free (the concrete type at runtime may
		// differ from the initializer's after reassignment, so destroy must
		// dispatch through the vtable rather than call a fixed concrete fn).
		if (
			storage_is_trait_concrete &&
			concrete_struct_name &&
			status.structs.find((s) => s.name === concrete_struct_name)?.is_class
		) {
			if (!status.class_vars) status.class_vars = new Set();
			status.class_vars.add(node.name);
			// Record the trait on the declaration itself (not a name-keyed map):
			// auto_free reclaims THIS declaration through the trait's destroy
			// shim, so a same-named variable in another scope can never inherit
			// the binding (see DeclarationNode.trait_class_trait).
			node.trait_class_trait = node.type.name;
			if (node.type?.name) {
				if (!status.variable_types) status.variable_types = new Map();
				status.variable_types.set(node.name, node.type);
			}
			// A BORROW initializer (a non-`owned_return` accessor: `.at(i)` /
			// `.first()`) yields a concrete-class element the CONTAINER owns —
			// the local is a non-mv alias, so it must not be reclaimed at
			// scope exit or reassignment (doing so frees the container's
			// element). A `mv out T` accessor (`.pop()`) or a fresh
			// constructor transfers ownership. Mirrors the unknown-concrete
			// method-return branch below and the aarch64 declaration path.
			const borrow_initializer =
				node.value?.node_type === "access" &&
				(node.value as AccessNode).access.node_type === "access_func" &&
				!((node.value as AccessNode).access as AccessFunctionCallNode).owned_return;
			if (borrow_initializer) {
				if (!status.class_alias_vars) status.class_alias_vars = new Set();
				status.class_alias_vars.add(node.name);
				// Runtime owns-flag (mirrors the plain-class alias machinery):
				// a borrowed slot only owns its value AFTER a reassignment to a
				// fresh instance, and a conditional store means that decision
				// must be made at runtime. The scope-exit reclaim (auto_free's
				// trait branch) and the reassignment reclaim both gate on it.
				if (!status.c_alias_owns_flags) status.c_alias_owns_flags = new Map();
				if (!status.c_alias_owns_flags.has(node.name)) {
					const flag = `_alias_owns_${safe_name}`;
					status.c_alias_owns_flags.set(node.name, flag);
					status.code += `int ${flag} = 0;\n`;
				}
				if (!status.alias_decl_frames) status.alias_decl_frames = new Map();
				status.alias_decl_frames.set(node.name, status.scoped_declarations);
			} else {
				status.scoped_declarations.push(node);
			}
			status.code += node.is_module_init ? safe_name : `void *${safe_name}`;
			if (node.value) {
				status.code += ` = (void *)`;
				emit_init_value(node.value, nir_init, status);
			}
			status.code += `;\n`;
			return;
		}
		// STRUCT_PLAN_3 B4 — trait handles are boxed, mv values. A trait
		// handle MOVED from another trait local transfers the pointer: the
		// donor's anchor slot is spliced (it loses its scope-exit destroy)
		// and this binding becomes the instance's single owner.
		if (
			storage_is_trait_concrete &&
			node.value &&
			!concrete_struct_name &&
			node.value.node_type === "value" &&
			!!status.traits.find((t) => t.name === type_from_value_node(node.value!)?.name)
		) {
			if (!status.class_vars) status.class_vars = new Set();
			status.class_vars.add(node.name);
			node.trait_class_trait = node.type.name;
			if (node.type?.name) {
				if (!status.variable_types) status.variable_types = new Map();
				status.variable_types.set(node.name, node.type);
			}
			const donor = (node.value as ValueNode).value;
			splice_decl_from_c_scopes(status, donor);
			if (!status.moved) status.moved = new Set();
			status.moved.add(donor);
			status.scoped_declarations.push(node);
			status.code += node.is_module_init
				? `${safe_name} = (void *)`
				: `void *${safe_name} = (void *)`;
			emit_init_value(node.value, nir_init, status);
			status.code += `;\n`;
			return;
		}
		// STRUCT_PLAN_3 B4 — a trait-typed local initialized from a
		// branching expression (`var Speaker s = match … { case .a ->
		// Dog() }`): the arms are uniformly fresh temporaries of ONE
		// concrete conformer (the checker's gate), so join them into a
		// concrete-struct temp (a C `switch` statement cannot ride as an
		// initializer) and box the winner at the join point — the same
		// malloc + strdup contract as the direct initializer below.
		// Uniformly trait-typed arms join the handle word instead.
		if (storage_is_trait_concrete && node.value && is_branch_expression(node.value)) {
			const uniform = uniform_branch_conformer(
				node.value,
				node.type.name,
				status,
				type_from_value_node,
			);
			const uniform_struct = uniform?.struct;
			if (uniform_struct || uniform?.is_trait_handle) {
				if (!status.class_vars) status.class_vars = new Set();
				status.class_vars.add(node.name);
				node.trait_class_trait = node.type.name;
				if (node.type?.name) {
					if (!status.variable_types) status.variable_types = new Map();
					status.variable_types.set(node.name, node.type);
				}
				status.scoped_declarations.push(node);
				if (uniform!.is_trait_handle) {
					status.code += `void *${safe_name};\n`;
					const old_return_assign = status.return_assign;
					status.return_assign = safe_name;
					build_node(node.value, status);
					status.return_assign = old_return_assign;
					return;
				}
				const strdup_string_fields =
					!owns_strings_uniformly(uniform_struct!) &&
					!uniform_struct!.functions.some((f) => f.name === "#destroy") &&
					struct_needs_auto_destroy(uniform_struct!, status);
				const string_fields = strdup_string_fields ? direct_string_fields(uniform_struct!) : [];
				const temp = `_box_${safe_name}`;
				status.code += `struct ${uniform_struct!.name} ${temp};\n`;
				const old_return_assign = status.return_assign;
				status.return_assign = temp;
				build_node(node.value, status);
				status.return_assign = old_return_assign;
				for (const f of string_fields) {
					status.code += `${temp}.${f.name} = nomen_str_dup(${temp}.${f.name});\n`;
				}
				status.code += node.is_module_init
					? `${safe_name} = (void *)malloc(sizeof(struct ${uniform_struct!.name}));\n`
					: `void *${safe_name} = (void *)malloc(sizeof(struct ${uniform_struct!.name}));\n`;
				status.code += `*(struct ${uniform_struct!.name} *)${safe_name} = ${temp};\n`;
				return;
			}
		}
		// STRUCT_PLAN_3 B4 — a trait-typed local whose concrete storage is a
		// VALUE struct boxes it (T1/T4: the annotation is the marker; the
		// inline tier-1 representation is retired). The handle is a heap
		// instance whose first word is the conformer's vtable — exactly the
		// representation a class-backed slot holds — so vtable dispatch,
		// trait-field accessors, and `<Trait>_destroy` teardown work
		// verbatim, and the slot can be reassigned across conformers.
		// Boxing takes ownership (T2):
		//   - a fresh temporary (constructor / struct-returning call) is
		//     built into a stack temp, its direct string fields are strdup'd
		//     (the box's destroy frees every string field it holds), and the
		//     bytes mv into the malloc'd box;
		//   - a bare value-struct local is MOVED into the box: unrecorded
		//     (rodata/borrow) string fields are strdup'd IN PLACE first, the
		//     bytes are copied, and the donor loses its teardown and records
		//     (the box owns the transferred state now).
		if (storage_is_trait_concrete && node.value && concrete_struct_name) {
			const concrete_struct = status.structs.find((s) => s.name === concrete_struct_name);
			if (concrete_struct && !concrete_struct.is_class) {
				if (!status.class_vars) status.class_vars = new Set();
				status.class_vars.add(node.name);
				node.trait_class_trait = node.type.name;
				if (node.type?.name) {
					if (!status.variable_types) status.variable_types = new Map();
					status.variable_types.set(node.name, node.type);
				}
				// The box's destroy dispatches through the vtable's destroy
				// slot — populated when the struct has a user `#destroy` or
				// owns fields the auto destroy reclaims. Only then does
				// strdup'ing the fields pay off; otherwise the box keeps the
				// raw (rodata/borrow) bytes and a strdup would leak (the
				// shim's NULL destroy slot frees nothing).
				const strdup_string_fields =
					!concrete_struct.functions.some((f) => f.name === "#destroy") &&
					struct_needs_auto_destroy(concrete_struct, status);
				// B1 cutover: an OWNING struct's string fields are uniformly
				// heap at the temp (the ctor strdup'd, stores strdup) — the
				// bytes transfer to the box as-is and its destroy frees them;
				// a strdup here would orphan the temp's copy.
				const string_fields =
					strdup_string_fields && !owns_strings_uniformly(concrete_struct)
						? direct_string_fields(concrete_struct)
						: [];
				const donor_name =
					node.value.node_type === "value" ? (node.value as ValueNode).value : undefined;
				if (donor_name !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(donor_name)) {
					// Boxing mv from a bare local: strdup the UNRECORDED
					// (rodata/borrow) string fields in place — the box's
					// destroy frees every string field — then transfer the
					// recorded ones silently (the box owns them now).
					const recorded = new Set<string>();
					for (const key of status.heap_string_fields ?? []) {
						if (key.startsWith(`${donor_name}.`)) {
							recorded.add(key.slice(donor_name.length + 1));
						}
					}
					const unrecorded = owns_strings_uniformly(concrete_struct)
						? []
						: string_fields.filter((f) => !recorded.has(f.name));
					if (unrecorded.length > 0) {
						status.code += `{ struct ${concrete_struct.name} *_src = (struct ${concrete_struct.name} *)&`;
						status.suppress_dereference = true;
						build_node(node.value, status);
						status.suppress_dereference = false;
						status.code += `; `;
						for (const f of unrecorded) {
							status.code += `_src->${f.name} = nomen_str_dup(_src->${f.name}); `;
						}
						status.code += `};\n`;
					}
					for (const key of Array.from(status.heap_string_fields ?? [])) {
						if (key.startsWith(`${donor_name}.`)) status.heap_string_fields!.delete(key);
					}
					// The donor's bytes were moved into the box: no teardown.
					splice_decl_from_c_scopes(status, donor_name);
					if (!status.moved) status.moved = new Set();
					status.moved.add(donor_name);
					status.code += node.is_module_init
						? `${safe_name} = (void *)malloc(sizeof(struct ${concrete_struct.name}));\n`
						: `void *${safe_name} = (void *)malloc(sizeof(struct ${concrete_struct.name}));\n`;
					status.code += `*(struct ${concrete_struct.name} *)${safe_name} = `;
					status.suppress_dereference = true;
					build_node(node.value, status);
					status.suppress_dereference = false;
					status.code += `;\n`;
				} else {
					// Fresh temporary (constructor / struct-returning call):
					// construct into a stack temp, strdup its string fields,
					// mv the bytes into the box.
					const temp = `_box_${safe_name}`;
					status.code += `struct ${concrete_struct.name} ${temp} = `;
					emit_init_value(node.value, nir_init, status);
					status.code += `;\n`;
					for (const f of string_fields) {
						status.code += `${temp}.${f.name} = nomen_str_dup(${temp}.${f.name});\n`;
					}
					status.code += node.is_module_init
						? `${safe_name} = (void *)malloc(sizeof(struct ${concrete_struct.name}));\n`
						: `void *${safe_name} = (void *)malloc(sizeof(struct ${concrete_struct.name}));\n`;
					status.code += `*(struct ${concrete_struct.name} *)${safe_name} = ${temp};\n`;
				}
				status.scoped_declarations.push(node);
				return;
			}
		}
		// A trait-typed local initialized from a method-call return (e.g.
		// `var Speaker p = pets.at(i)` or `var Speaker p = pets.pop()`)
		// holds a vtable-bearing class pointer the callee already
		// allocated — the concrete struct isn't statically known (the
		// method's declared return type is the trait), so storage must be
		// a pointer (`void *`) dispatched through the trait vtable. The
		// HandleBuffer<Trait> slot already stores a correct vtable-bearing
		// class pointer, so dispatch works once the local is tracked in
		// class_vars (build_vtable_target passes it by value, not &name)
		// and variable_types (so accesses are recognized as trait
		// dispatch). Ownership follows the callee's return convention: a
		// `mv out T` method (`owned_return`, e.g. `list.pop()`) transfers
		// ownership (destroy + free at scope exit via the declaration's
		// trait record); a plain borrow (e.g. `.at(i)`) does not (the container still
		// owns the element), so the local is recorded as an alias and
		// never freed.
		const val_is_trait_method_return =
			storage_is_trait_concrete &&
			!concrete_struct_name &&
			((node.value?.node_type === "access" &&
				(node.value as AccessNode).access.node_type === "access_func") ||
				// STRUCT_PLAN_3 B4: a free function returning the trait
				// (`var Rule r = pick()`) yields the same owned-or-borrowed
				// handle — owned unless the function is a registered
				// borrow-returner (bounded leak posture, as for classes).
				(node.value !== undefined &&
					node.value.node_type === "func_call" &&
					!!status.traits.find((t) => t.name === type_from_value_node(node.value!)?.name)) ||
				// B5: a trait-typed FIELD read (`h.pet`, e.g. a call-argument
				// temp) is the field's handle, borrowed — the owning struct
				// still frees it.
				(node.value?.node_type === "access" &&
					(node.value as AccessNode).access.node_type === "access_field" &&
					!!status.traits.find((t) => t.name === type_from_value_node(node.value!)?.name)));
		if (val_is_trait_method_return && node.value) {
			const inner =
				node.value.node_type === "access"
					? ((node.value as AccessNode).access as AccessFunctionCallNode)
					: undefined;
			if (!status.class_vars) status.class_vars = new Set();
			status.class_vars.add(node.name);
			// Same declaration-carried trait record as above: ownership (destroy
			// + free at scope exit) rides on this node, not a body-global map.
			node.trait_class_trait = node.type.name;
			if (node.type?.name) {
				if (!status.variable_types) status.variable_types = new Map();
				status.variable_types.set(node.name, node.type);
			}
			// `var Speaker old = mv h.pet swap Cat(4)` (B5): the binding takes
			// the field's handle (owned), and the replacement — boxed when it
			// is a value conformer — is stored back into the field.
			const swap_field = !!node.swap && inner?.node_type === "access_field" ? node.swap : undefined;
			const owned =
				swap_field !== undefined ||
				(inner !== undefined || node.value.node_type !== "func_call"
					? !!inner?.owned_return
					: !call_returns_borrow(node.value));
			if (owned) {
				status.scoped_declarations.push(node);
			} else {
				if (!status.class_alias_vars) status.class_alias_vars = new Set();
				status.class_alias_vars.add(node.name);
			}
			status.code += node.is_module_init ? safe_name : `void *${safe_name}`;
			if (node.value) {
				status.code += ` = (void *)`;
				emit_init_value(node.value, nir_init, status);
			}
			status.code += `;\n`;
			if (swap_field) {
				const saved = begin_code_scratch(status);
				status.suppress_dereference = true;
				build_node(node.value, status);
				status.suppress_dereference = false;
				const field_access = end_code_scratch(status, saved);
				status.code += `${field_access} = `;
				if (!try_emit_boxed_trait_arg_c(status, swap_field, node.type.name)) {
					status.code += `(void *)`;
					emit_swap_value(swap_field, nir_swap, status);
					if (swap_field.node_type === "value") {
						splice_decl_from_c_scopes(status, (swap_field as ValueNode).value);
					}
				}
				status.code += `;\n`;
			}
			return;
		}
		if (node.type.is_pointer) {
			// A `ptr T` local is a bare machine word (an address). It is
			// never auto-freed — unsafe code owns the pointee explicitly.
			status.code += `${pointer_element_c_type(node.type, status)} *${safe_name}`;
			if (node.value) {
				status.code += ` = `;
				emit_init_value(node.value, nir_init, status);
			}
			status.code += `;\n`;
			return;
		}
		// `var ref T x = y` declares x as a pointer to y (mutable alias).
		// Emit `T *x = &y` and track x in function_ref_params so accesses
		// use `->` and value-uses dereference. Ref locals don't own data,
		// so they are NOT added to scoped_declarations.
		// The VALUE-STRUCT alias (`ref Row row = list.at(i)` — the element
		// borrow, docs/HANDLERS.md Stage 4) rides `is_ref_binding` (the
		// checker normalizes the declaration keyword): its initializer is the
		// stamped `slot_ptr`/`get_ptr` call, which RETURNS the slot pointer —
		// emit it bare (no `&`, no struct copy). Scalars take the same path
		// (`ref int v = map.get_or_panic(k)`): the slot pointer needs a
		// pointer local, not the bare word a plain scalar declaration makes.
		const init_is_slot_load =
			node.is_ref_binding === true &&
			!!node.value &&
			node.value.node_type === "access" &&
			((node.value as AccessNode).access as AccessFunctionCallNode).is_element_slot_load === true;
		const value_struct_ref_alias =
			node.is_ref_binding === true &&
			!node.type.is_ref &&
			(init_is_slot_load ||
				!!status.structs.find(
					(s) =>
						s.name === (mono_name ?? node.type.name) &&
						!s.is_class &&
						!s.is_simple_type &&
						!s.is_generic,
				));
		if ((node.type.is_ref || value_struct_ref_alias) && !node.type.is_array) {
			// A slot-load initializer's call may carry hoisted argument temps
			// (a computed key: `m.get_or_panic(k % n).field` — the checker
			// parks them on the initializer access). They must surface as
			// statements BEFORE the declaration line — building them through
			// the initializer would land them mid-expression (invalid C:
			// `T *x = long t = ...;`).
			if (init_is_slot_load && node.value) {
				emit_allocations(node.value, status);
			}
			if (mono_struct) {
				status.code += `struct ${mono_name} *${safe_name}`;
			} else {
				status.code += `${c_type(node.type.name)} *${safe_name}`;
			}
			if (node.value) {
				if (!init_is_slot_load) {
					status.code += ` = &`;
				} else {
					status.code += ` = `;
				}
				build_node(node.value, status);
			}
			status.code += `;\n`;
			if (!status.function_ref_params) status.function_ref_params = new Set();
			status.function_ref_params.add(node.name);
			if (!status.ref_local_vars) status.ref_local_vars = new Set();
			status.ref_local_vars.add(node.name);
			if (init_is_slot_load) {
				if (!status.ref_slot_vars) status.ref_slot_vars = new Set();
				status.ref_slot_vars.add(node.name);
			}
			if (node.type?.name) {
				if (!status.variable_types) status.variable_types = new Map();
				status.variable_types.set(node.name, node.type);
			}
			return;
		}
		// `var q = p` where p is a class variable creates an ALIAS (pointer
		// copy), not a fresh owner. Aliases must not be freed at scope exit —
		// the original declaration owns the instance. Likewise, `var Elephant
		// cur = list.at(i)` initializes from a method call (access node) that
		// returns a BORROW — the instance is owned by the container, not by
		// this variable. Such borrows must not be freed either. (Constructor
		// calls and factory functions are `func_call` nodes, which transfer
		// ownership — EXCEPT scan-detected borrow-returning functions like
		// `box_at`, whose class return is a container reference the callee's
		// owner frees.)
		// An `access` that is an ownership-transferring method (`mv out T`,
		// e.g. `list.pop()`) returns a fresh owned instance — it is NOT a borrow,
		// so the variable genuinely owns it and must be freed at scope exit.
		// Only treat a non-`owned_return` access as an alias/borrow.
		const val_is_owned_return =
			node.value?.node_type === "access" &&
			(node.value as AccessNode).access.node_type === "access_func" &&
			!!((node.value as AccessNode).access as AccessFunctionCallNode).owned_return;
		const val_is_borrowing_call =
			node.value?.node_type === "func_call" && !!call_returns_borrow(node.value);
		const val_is_class_alias =
			is_class_type &&
			((node.value?.node_type === "value" &&
				!!status.class_vars?.has((node.value as ValueNode).value)) ||
				val_is_borrowing_call ||
				(node.value?.node_type === "access" && !val_is_owned_return));
		// A `var string x = "literal"` where x is later reassigned ONLY to
		// borrowed values (e.g. `filename = init.args.at(1)`) must not strdup
		// the literal: x never owns a heap value, so a pre-emptive copy would
		// leak when the borrow branch isn't taken (auto_free can't tell at
		// scope exit whether the borrow happened). Treat the initial literal
		// like a borrow from the start — don't track it for free.
		// A `const string x = "literal"` is likewise never reassigned, so its
		// bare literal is never owned and must not be freed (freeing a string
		// literal is an invalid free / crash). Treat const literals as
		// borrow-only unconditionally.
		const val_is_string_literal =
			node.value?.node_type === "value" &&
			(node.value as ValueNode).value.length >= 2 &&
			(node.value as ValueNode).value.startsWith('"') &&
			(node.value as ValueNode).value.endsWith('"');
		// A `var string t = obj.field` local reads a BORROW of the struct's
		// storage — it must not be freed at scope exit, and a `return t` must
		// strdup it (the caller frees every string return). Mark it borrow-only
		// (mirrors the aarch64 backend, where a non-heap source is a borrow).
		// Exception: a TUPLE-DESTRUCTURE binding (`var [a, n] = f()` lowers to
		// `a = _tuple_dst._0`) TRANSFERS the tuple temp's normalized (heap)
		// field — that binding owns its copy.
		const field_access_target_name =
			node.value?.node_type === "access" && (node.value as AccessNode).target?.node_type === "value"
				? ((node.value as AccessNode).target as ValueNode).value
				: "";
		const val_is_field_access =
			!val_is_string_literal &&
			node.value?.node_type === "access" &&
			(node.value as AccessNode).access?.node_type === "access_field" &&
			!field_access_target_name.startsWith("_tuple");
		const is_borrow_only_string =
			node.type.name === "string" &&
			val_is_string_literal &&
			(node.declaration === "const" ||
				(node.declaration === "var" && !!status.c_borrow_only_strings?.has(node.name)));
		// A `mv`-out field read with a swap (`var s = mv p.name swap ""`)
		// TRANSFERS a `mv` struct's uniformly-heap field to the binding —
		// the binding owns it and the swap revalidates the field. Only a plain
		// (non-mv) field read is a borrow, and a tuple/anon temp's field
		// stays record/binding-based (the dedicated paths own it).
		const move_swap_owner_type =
			node.value?.node_type === "access"
				? type_from_value_node((node.value as AccessNode).target)
				: undefined;
		const move_swap_owner_struct = move_swap_owner_type?.name
			? status.structs.find((s) => s.name === move_swap_owner_type.name && !s.is_simple_type)
			: undefined;
		const is_move_swap_field_string =
			node.type.name === "string" &&
			!node.type.is_array &&
			!!node.swap &&
			node.value?.node_type === "access" &&
			!!(node.value as ValueNode).is_moved &&
			!!move_swap_owner_struct &&
			owns_strings_uniformly(move_swap_owner_struct);
		const is_borrow_field_string =
			node.type.name === "string" &&
			node.declaration === "var" &&
			val_is_field_access &&
			!is_move_swap_field_string;
		if (is_borrow_only_string || is_borrow_field_string) {
			if (!status.string_borrow_vars) status.string_borrow_vars = new Set();
			status.string_borrow_vars.add(node.name);
		}
		if (
			!val_is_class_alias &&
			!is_borrow_only_string &&
			!is_borrow_field_string &&
			!node.type.is_view
		) {
			status.scoped_declarations.push(node);
			// Track owned string vars in a set that persists across scope
			// resets (unlike scoped_declarations). A reassignment inside a
			// loop body (`s = s + "x"`) needs to know the outer `s` is an
			// owned string so it can free the old value each iteration.
			if (node.type?.name === "string" && !node.type.is_array) {
				if (!status.owned_string_vars) status.owned_string_vars = new Set();
				status.owned_string_vars.add(node.name);
				// An owned string local carries a runtime "moved" flag (0 =
				// owns, 1 = moved out) — the same conditional-move contract
				// as the mv-struct flag below. A `return <local>` inside a
				// branch transfers ownership ONLY on that path: the flag lets
				// every other exit (sibling returns, break/continue, the
				// fall-through tail) still reclaim the heap copy instead of
				// the build-time frame splice dropping the free there (a
				// local owning string conditionally returned leaked its
				// allocation on the not-moved paths). Globals (module init)
				// have no return path.
				if (!node.is_module_init) {
					const flag = `_mv_owns_${safe_name}`;
					status.code += mv_owns_flag_decl(flag);
					if (!status.c_mv_owns_flags) status.c_mv_owns_flags = new Map();
					status.c_mv_owns_flags.set(node.name, flag);
				}
			}
			// An owning `mv` value-struct local carries a runtime "moved" flag
			// (0 = owns, 1 = moved out). A CONDITIONAL move (inside a
			// branch/loop) leaves the local owning its value on the not-taken
			// path, so the scope-exit / return destroy is guarded on this flag
			// (see c_mv_owns_flags) — otherwise that path leaked the struct's
			// string fields (the `#init`-strdup'd default). Mirrors the
			// aarch64 backend's mv_owns_flag.
			const mv_decl_struct = node.type?.name
				? status.structs.find(
						(s) => s.name === mono_type_name(node.type) && !s.is_simple_type && !s.is_generic,
					)
				: undefined;
			if (
				mv_decl_struct?.is_owning === true &&
				!mv_decl_struct.name.startsWith("_Tuple_") &&
				!mv_decl_struct.name.startsWith("_Anon_") &&
				!node.type.is_nullable &&
				struct_needs_destroy_by_name(mv_decl_struct.name, status)
			) {
				const flag = `_mv_owns_${safe_name}`;
				status.code += mv_owns_flag_decl(flag);
				if (!status.c_mv_owns_flags) status.c_mv_owns_flags = new Map();
				status.c_mv_owns_flags.set(node.name, flag);
			}
		} else {
			// Record this as an object-level alias (`var R q = p`): it does
			// not own its current value until reassigned, so a later
			// reassignment must NOT destroy the shared old instance (unlike a
			// genuine owner, even one declared in an outer scope). This set
			// persists across scope resets, so it survives loop bodies.
			if (!status.class_alias_vars) status.class_alias_vars = new Set();
			status.class_alias_vars.add(node.name);
			// A class alias gets a runtime ownership flag (mirrors aarch64's
			// alias_owns_flag stack slot): an alias only owns its value after
			// its first reassignment to a fresh instance, and inside a loop
			// that decision is per-iteration, so it must be made at runtime.
			// Also record the declaration frame so a reassignment registers
			// the alias's scope-exit destroy in the scope that declared it
			// (not a loop body it happens to be reassigned in).
			if (is_class_type) {
				if (!status.c_alias_owns_flags) status.c_alias_owns_flags = new Map();
				if (!status.c_alias_owns_flags.has(node.name)) {
					const flag = `_alias_owns_${safe_name}`;
					status.c_alias_owns_flags.set(node.name, flag);
					status.code += `int ${flag} = 0;\n`;
				}
				if (!status.alias_decl_frames) status.alias_decl_frames = new Map();
				status.alias_decl_frames.set(node.name, status.scoped_declarations);
			}
			// Track the source variable as aliased so that a later
			// reassignment of the source (`a = Box(99)`) does NOT eagerly
			// free the old instance — the alias (`b`) still references it.
			if (node.value?.node_type === "value") {
				const src_name = (node.value as ValueNode).value;
				if (status.class_vars?.has(src_name)) {
					if (!status.aliased_class_sources) status.aliased_class_sources = new Set();
					status.aliased_class_sources.add(src_name);
					// Record which alias declaration(s) point at this source, so
					// a later reassignment of the source can transfer ownership
					// of the old instance to the alias (freed once at scope exit).
					if (!status.class_alias_source_map) status.class_alias_source_map = new Map();
					const list = status.class_alias_source_map.get(src_name) ?? [];
					list.push(node);
					status.class_alias_source_map.set(src_name, list);
				}
			}
		}
		// `var List b = mv a` (struct mv): ownership transfers from a to b.
		// Remove the source `a` from whichever scope frame holds it (it may be
		// declared in an OUTER scope when the declaration sits inside an
		// if/loop branch) so it won't be destroyed at scope exit (b owns the
		// data now). A base-bearing anon literal with a `mv` base (`var x =
		// [ .. mv y, f = v ]`) transfers the same way — the base's bytes
		// landed in the destination, so the donor must not be destroyed.
		// A swap revalidates the source (`var string b = mv a swap ""`): the
		// source stays registered (it now holds the replacement) instead of
		// being spliced as a moved-out donor. Its auto-free is suppressed via
		// `moved_string_vars` in the string branch below.
		const move_swap_string_value =
			!!node.swap && node.type.name === "string" && !node.type.is_array;
		// A STRING donor (`var string? b = mv a`) defers the splice to the
		// string branch below: it decides transfer-vs-dup from the donor's
		// actual ownership. Splicing here assumed the pair transfers, but the
		// dup path (a donor whose heap ownership the transfer predicate can't
		// see — e.g. a concat-initialized local) then strdups from a donor
		// whose scope-exit free was just suppressed — leaking the donor's
		// bytes.
		const moved_string_donor =
			node.declaration === "var" &&
			node.type.name === "string" &&
			!node.type.is_view &&
			!node.type.is_array &&
			node.value?.node_type === "value" &&
			!!(node.value as ValueNode).is_moved;
		if (
			node.value?.node_type === "value" &&
			(node.value as ValueNode).is_moved &&
			!is_class_type &&
			!move_swap_string_value &&
			!moved_string_donor
		) {
			// A donor that keeps a run-time "moved out" state stays declared,
			// so a later reassignment (`prev = mv curr` after `const t = mv
			// prev`) displaces nothing it no longer owns and its scope-exit
			// free covers the new value: a heap array is cleared, a string
			// pair's buffer is dropped (the new binding holds the copied
			// pair), and a flagged mv struct sets its flag. Splicing instead
			// made the reassignment free the buffer the new binding owns.
			// So does a move on one path only: the other paths still own it.
			const keeps =
				(node.value as ValueNode).donor_reinit || !!owning_flagged_donor(node.value!, status);
			if (!keeps || !release_moved_donor(node, status)) {
				splice_decl_from_c_scopes(status, (node.value as ValueNode).value);
			}
			// A moved fixed array (`const m = mv a`, a pointer alias in C)
			// takes over the element cleanup its source was registered for.
			const moved_source = (node.value as ValueNode).value;
			if (node.type.is_array && status.stack_array_vars?.has(moved_source)) {
				status.stack_array_vars.add(node.name);
				status.stack_array_lengths?.set(
					node.name,
					status.stack_array_lengths.get(moved_source) ?? "0",
				);
			}
			// An `mv u = t` string declaration owns the transferred pair
			// exclusively: record it so later `s = mv u` sites see the
			// ownership the splice-based transfer carries (the bare-value
			// initializer shape is invisible to the heap_strings-less
			// predicate, which would then dup instead of transfer). A `const s =
			// mv c` binding owns it the same way (without the record its
			// scope-exit free was skipped — a leak).
			if (
				(node.declaration === "mv" || node.declaration === "const") &&
				node.type.name === "string" &&
				!node.type.is_view &&
				!node.type.is_array
			) {
				if (!status.heap_strings) status.heap_strings = new Set();
				status.heap_strings.add(node.name);
			}
		} else if (node.value?.node_type === "anon_struct") {
			const lit_base = (node.value as AnonStructNode).base;
			if (lit_base?.node_type === "value" && (lit_base as ValueNode).is_moved && !is_class_type) {
				splice_decl_from_c_scopes(status, (lit_base as ValueNode).value);
			}
		}
		if (node.type?.name) {
			if (!status.variable_types) status.variable_types = new Map();
			status.variable_types.set(node.name, node.type);
		}
		if (is_class_type) {
			// Track class-typed vars so build_access_node uses `->` and
			// build_value_node does NOT emit `*` (the pointer IS the value).
			if (!status.class_vars) status.class_vars = new Set();
			status.class_vars.add(node.name);
			// When a class var captures the result of a call that also
			// received a same-type class temporary as a non-mv arg (the
			// hoisted `_param_N` for e.g. `Box(5)`), the callee may return
			// that very instance (e.g. `return x ?? fallback`). Both the
			// result var and the temporary would then point at one
			// allocation and auto_free would double-free. The result var
			// supersedes the temporary, so drop the temporary from
			// scoped_declarations (shared decision with the aarch64 backend).
			if (node.value?.node_type === "func_call") {
				consolidate_temp_anchors(status, node.value as FunctionCallNode, node.type.name);
			}
		}
		// An `int[]`/`int[N]`/literal-backed declaration is a fixed-size stack C
		// array (e.g. `long nums[3] = {1, 2, 3}`). A heap `Array<T>` declaration
		// (`is_array_heap`, e.g. `var Array<int> x = [2,4,6]`) is NOT a stack
		// array — it materialises as a heap `struct Array_<T>*` buffer (handled
		// by the literal/range heap path below). Any other initializer
		// (e.g. Array.with(...) which returns a heap pointer) or no initializer
		// at all is emitted as a pointer to the element type.
		// A fixed-size local with no initializer (`var int[3] a`) is a
		// zeroed stack array too (it used to be an uninitialized pointer).
		const is_zeroed_stack_array =
			!node.value &&
			node.type.storage_kind === "stack_array" &&
			!node.type.elem &&
			!node.type.is_view &&
			!node.type.is_ref &&
			!node.type.is_nullable_array &&
			node.type.length?.node_type === "value" &&
			/^\d+$/.test(String((node.type.length as ValueNode).value));
		const is_stack_array =
			node.type.storage_kind === "stack_array" &&
			!node.is_heap_array_literal &&
			(node.value?.node_type === "array" ||
				node.value?.node_type === "range" ||
				is_zeroed_stack_array);
		// Array from a function call (e.g. `var Box[] r = make_arr()`) is a
		// heap-allocated Array_<T> buffer pointer — not a stack C array. Only
		// apply this for function-call initializers; declarations with no value
		// or other initializer types fall through to the generic pointer path.
		// Note: a stack array is identified by `is_stack_array` (initializer is
		// an `array`/`range` literal) — not by the presence of a `length`, since
		// `Array.with(v, LITERAL_N)` also carries a compile-time length but is
		// still heap-allocated.
		const is_heap_array_from_call =
			!!node.type.is_array &&
			!is_stack_array &&
			(node.value?.node_type === "func_call" ||
				(node.value?.node_type === "access" &&
					(node.value as AccessNode).access.node_type === "access_func") ||
				(node.value?.node_type === "op" &&
					!!(node.value as OperationNode).operator_func?.struct_name?.startsWith("Array")) ||
				// `const w = mv q`: the donor's buffer transfers to the binding.
				(node.value?.node_type === "value" &&
					!!node.value.is_moved &&
					node.type.storage_kind === "heap_array"));
		const is_null_init =
			!node.value ||
			(node.value.node_type === "value" && (node.value as ValueNode).value === "null");
		if (
			(node.value?.node_type === "op" && (node.value as OperationNode).null_array_coalesce) ||
			(node.value?.node_type === "null_access" && node.type.is_nullable_array)
		) {
			// A borrowed `xs ?? fallback` temp (never freed: transferred), or
			// an array-valued chain (`xs?.copy()` owned and freed null-guarded;
			// `p?.xs` borrowed and transferred).
			status.code += `struct Array_${mono_type_name(node.type)}* ${safe_name}`;
			if (!status.heap_array_vars) status.heap_array_vars = new Set();
			status.heap_array_vars.add(node.name);
		} else if (node.type.is_nullable_array && is_null_init) {
			// `var Array<int>? x = null`: an owned heap-array slot that starts
			// as the null pointer (stores free the displaced buffer; the
			// scope-exit free is null-guarded).
			status.code += `struct Array_${mono_type_name(node.type)}* ${safe_name} = 0`;
			if (!status.heap_array_vars) status.heap_array_vars = new Set();
			status.heap_array_vars.add(node.name);
			return;
		} else if (
			is_heap_array_from_call ||
			// A heap `T[]` joined from match/switch/if arms: each arm stores
			// its own owned buffer (a call's result, or a literal arm the
			// checker turned into `[…].copy()`).
			(node.type.storage_kind === "heap_array" &&
				!node.type.elem &&
				(node.value?.node_type === "match" ||
					node.value?.node_type === "switch" ||
					node.value?.node_type === "if"))
		) {
			status.code += `struct Array_${mono_type_name(node.type)}* ${safe_name}`;
			// A `ref out` call lends the owner's buffer: the binding borrows
			// it, so scope exit frees nothing (the owner frees it).
			if (!call_returns_borrow(node.value)) {
				if (!status.heap_array_vars) status.heap_array_vars = new Set();
				status.heap_array_vars.add(node.name);
			}
		} else if (
			node.is_heap_array_literal ||
			node.is_heap_array_copy ||
			// A heap `Array<T>` declared with a literal/range initializer
			// (`var Array<int> x = [2,4,6]` / `= 1 .. 3`) — not a hoisted temp,
			// but the same heap-buffer materialisation.
			(node.type.storage_kind === "heap_array" &&
				(node.value?.node_type === "array" || node.value?.node_type === "range"))
		) {
			// A hoisted array-literal/range/stack-var copy temp bound to a heap
			// `Array<T>` param (see check_function_call): the temp must be a heap
			// `struct Array_<T>*` buffer so the promoted param's
			// `.length`/`.at`/`.set`/iteration dispatch through the Array_<T>
			// methods. Register it in `heap_array_vars` so auto_free frees the
			// buffer (and its mv elements) at scope exit. The malloc +
			// header + element copies are emitted with the initializer below.
			// (A static literal is read the same way; auto_free skips it.)
			status.code += `struct Array_${mono_type_name(node.type)}* ${safe_name}`;
			if (!status.heap_array_vars) status.heap_array_vars = new Set();
			status.heap_array_vars.add(node.name);
		} else if (node.type.is_array && node.type.elem) {
			// A NESTED array declared from a non-literal, non-call initializer
			// (`var g2 = mv g`, a row transferred out of an outer array): the
			// value is the heap outer-buffer POINTER (`struct Array_<T>*` — its
			// slots are row pointers), so the declaration is a plain pointer.
			// Ownership follows the initializer (an `mv` transfer re-registers
			// the donor's cleanup as skipped), so no unconditional
			// `heap_array_vars` registration here — the moved-stamp gates the
			// heap walk below.
			status.code += `struct Array_${mono_type_name(node.type)}* ${safe_name}`;
		} else if (
			node.type.storage_kind === "heap_array" &&
			node.value?.node_type === "access" &&
			(node.value as AccessNode).access.node_type === "access_field"
		) {
			// A borrowed `Array<T>` field read (`const a = w.value`, a
			// generic's unwrapped `T` of an array type argument): the field
			// holds the heap `struct Array_<T>*` buffer, and the binding
			// borrows it (the owner frees it) — no `heap_array_vars` entry.
			// (Ahead of the struct arms: the array is named by its element.)
			status.code += `struct Array_${mono_type_name(node.type)}* ${safe_name}`;
		} else if (is_class_type) {
			if (node.is_module_init) {
				// A root-scope class global: the DEFINITION lives at file scope
				// (build_block_node's root scan put it in the header preamble),
				// so other functions' reads resolve. The spliced prologue
				// emission is the initializer ASSIGNMENT — a main-local
				// `struct X *g = ...` copy would shadow the global and leave
				// every other function's read undeclared (BUGS.md #5). A
				// no-initializer global is explicitly nulled (the reassign
				// paths free the displaced pointer, which must see NULL).
				status.code += node.value ? `${safe_name}` : `${safe_name} = (void *)0`;
			} else {
				status.code += `struct ${mono_name} *${safe_name}`;
			}
		} else if (concrete_struct_name) {
			// Carry the concrete backing on the declaration so COPIES of this
			// slot (`var Rule r3 = r2`) resolve the same struct.
			node.trait_concrete_struct = concrete_struct_name;
			status.code += `struct ${concrete_struct_name} ${safe_name}`;
		} else if (mono_struct) {
			// STRUCT_PLAN_3 Phase R tranche 3: a mv-struct GLOBAL's
			// definition lives at file scope (build_block_node's root scan put
			// the inline value in the header preamble), so other functions'
			// reads resolve — the same BUGS.md #5 shape as the class arm, with
			// the value-struct storage. The spliced prologue emission is the
			// initializer ASSIGNMENT (the constructor runs through `&name`).
			if (node.is_module_init) {
				status.code += `${safe_name}`;
			} else {
				status.code += `struct ${mono_name} ${safe_name}`;
			}
		} else if (node.type.is_view) {
			// A `view T` local is a non-mv (ptr, len) slice on the stack.
			// It borrows from its source and is never auto-freed.
			status.code += `nomen_view ${safe_name}`;
		} else if (node.type.is_array && !is_stack_array) {
			status.code += `${array_elem_c_type(node.type)} *${safe_name}`;
			// A heap array emitted as a plain `T*` pointer (e.g. from
			// `Array.with(v, n)`, whose inferred type carries a runtime length
			// so it doesn't take the struct-header path above) is still
			// malloc'd and must be freed at scope exit. Register it for a plain
			// `free()`. Only do this when the initializer is a call (owned heap
			// result), not a borrow/reference.
			const is_call_init =
				node.value?.node_type === "func_call" ||
				(node.value?.node_type === "access" &&
					(node.value as AccessNode).access.node_type === "access_func");
			if (is_call_init) {
				if (!status.heap_array_vars) status.heap_array_vars = new Set();
				status.heap_array_vars.add(node.name);
			}
		} else {
			status.code += `${is_stack_array ? array_elem_c_type(node.type) : c_type(node.type.name)} ${safe_name}`;
			// A no-initializer string local zero-initializes its pair: the
			// reassign paths free the displaced `.ptr` eagerly, which must see
			// NULL (a valid no-op free), never stack garbage.
			if (
				!node.value &&
				!is_stack_array &&
				node.type.name === "string" &&
				!node.type.is_view &&
				!node.type.is_array
			) {
				status.code += ` = {0, 0}`;
			}
		}
		if (is_stack_array) {
			status.code += `[`;
			if (node.type.length) {
				build_node(node.type.length, status);
			} else {
				// Empty typed array with no initializer — emit a placeholder
				// size so the C declaration is valid (the variable is unused).
				status.code += `1`;
			}
			status.code += `]`;
			if (is_zeroed_stack_array) status.code += ` = {0}`;
		}
		// Register stack (fixed-size) C arrays whose elements own heap data
		// (string / class / struct needing destroy) so build_auto_free frees
		// each element at scope exit. The backing array itself is not malloc'd,
		// but each element was. The declaration above already emitted the
		// correct C form (`char*`, `struct Box*`, or a primitive `long`).
		if (is_stack_array) {
			const elem_name = node.type.name;
			const elem_struct = status.structs.find((s) => s.name === elem_name);
			const elem_is_class = !!elem_struct?.is_class;
			const elem_is_string = elem_name === "string";
			const elem_struct_needs_destroy =
				!elem_is_class &&
				!elem_is_string &&
				!!status.structs.find((s) => s.name === elem_name && !s.is_simple_type && !s.is_generic) &&
				struct_needs_destroy_by_name(elem_name, status);
			if (elem_is_string || elem_is_class || elem_struct_needs_destroy) {
				if (!status.stack_array_vars) status.stack_array_vars = new Set();
				status.stack_array_vars.add(node.name);
				if (!status.stack_array_lengths) status.stack_array_lengths = new Map();
				// Capture the element-count expression text. `node.type.length`
				// is set for array-literal-backed stack arrays (e.g. the `3` in
				// `char* parts[3L]`); if absent, fall back to the value count.
				let len_text = "0";
				if (node.type.length) {
					const saved = begin_code_scratch(status);
					build_node(node.type.length, status);
					len_text = end_code_scratch(status, saved);
				} else if (node.value?.node_type === "array") {
					len_text = String((node.value as ArrayValuesNode).values.length);
				}
				status.stack_array_lengths.set(node.name, len_text);
			}
		}
		// Nullable struct value-type / nullable scalar local: the value is
		// stored normally (above), and a companion `<name>_has` flag tracks
		// nullness. Handle initialization here and skip the generic
		// `= value` path below.
		if (is_nullable_struct_type(node.type, status) || is_nullable_scalar_type(node.type, status)) {
			const flag = has_flag_name(safe_name);
			const is_null =
				!node.value ||
				(node.value.node_type === "value" && (node.value as ValueNode).value === "null");
			// FILE SCOPE: statics are zero-initialized, so `= 0` / no
			// initializer is already null. A non-null literal initializer
			// (the root pre-pass keeps only literal-initialized declarations
			// at file scope) lands on the VALUE slot declaration above — the
			// generic `= value` path would otherwise append onto the flag
			// declaration — and the flag is statically 1.
			if (!status.current_function && is_nullable_scalar_type(node.type, status)) {
				if (is_null) {
					status.code += `;\nunsigned char ${flag} = 0`;
					return;
				}
				status.code += ` = `;
				emit_init_value(node.value!, nir_init, status);
				status.code += `;\nunsigned char ${flag} = 1`;
				return;
			}
			// IN FUNCTION: the flag starts 0 and the value (when present) is
			// written with its companion flag below.
			// (A file-scope one is defined there already.)
			status.code += `;\n${node.is_module_init ? "" : "unsigned char "}${flag} = 0`;
			if (node.value && !is_null) {
				// A nullable function-call initializer
				// (`var T? x = f(...)`, T a struct or scalar) writes both
				// the value AND the null/non-null flag through the hidden
				// `_ret_has` out-param — set
				// status.current_nullable_call_flag so
				// build_function_call_node forwards `&<flag>` and the
				// callee writes the real null/non-null bit into it. Skip
				// the unconditional `<flag> = 1` otherwise. A nullable
				// CHAIN initializer (`var s = p?.score`) uses the same
				// protocol: the chain's statement-expression writes the
				// flag from its own hop tests.
				const call_ret = call_result_type(node.value);
				const value_is_nullable_call =
					(!!call_ret &&
						(is_nullable_struct_type(call_ret, status) ||
							is_nullable_scalar_type(call_ret, status))) ||
					has_null_chain(node.value);
				status.code += `;\n${safe_name} = `;
				if (value_is_nullable_call) {
					const old = status.current_nullable_call_flag;
					status.current_nullable_call_flag = flag;
					emit_init_value(node.value, nir_init, status);
					status.current_nullable_call_flag = old;
					// The callee's return-boundary normalization made the
					// returned struct's string fields uniformly heap-owned —
					// record them so scope exit frees them (flag-guarded in
					// auto_free: the null path leaves the value bytes
					// uninitialized). Mirrors the aarch64 sret branch.
					// A container borrow (`list.at_or_null(i)` over owning
					// elements) returns the slot's bytes, strings included:
					// detach them (flag-guarded) so the binding's scope-exit
					// destroy frees its own copies, as a non-nullable `at`
					// binding does.
					const borrow_init =
						node.value.node_type === "access"
							? ((node.value as AccessNode).access as { node_type?: string; name?: string })
							: undefined;
					const borrowed_struct =
						borrow_init?.node_type === "access_func" && call_returns_borrow(node.value)
							? resolve_struct_type(node.type, status)
							: undefined;
					if (
						borrowed_struct &&
						!borrowed_struct.is_class &&
						owns_strings_uniformly(borrowed_struct) &&
						// A pure borrow keeps the slot's ownership (its destroy
						// is suppressed), as for `at`.
						!is_pure_borrow_element_load(node, status)
					) {
						status.code += `;\n`;
						for (const line of borrow_string_dup_lines(
							borrowed_struct,
							"",
							safe_name,
							status,
							flag,
						)) {
							status.code += line;
						}
					} else if (!borrowed_struct || !is_pure_borrow_element_load(node, status)) {
						record_call_init_string_fields(node, status);
					}
				} else {
					const rhs_flag = nullable_value_flag_expr(node.value!, status);
					emit_init_value(node.value, nir_init, status);
					status.code += `;\n${flag} = ${rhs_flag ?? "1"}`;
				}
			}
			return;
		}
		if (node.value) {
			// A hoisted array-literal/range temp bound to a heap `Array<T>`
			// param, or a heap `Array<T>` declared directly with a literal/range
			// initializer (`var Array<int> x = [2,4,6]`): materialise a heap
			// `struct Array_<T>*` buffer (header + inline data) and copy the
			// literal's/range's elements in. `build_array_values_node`
			// strdup's string-literal elements, so each slot owns a heap copy
			// that auto_free reclaims at scope exit — matching how
			// `Array<T>.with`/`set` and stack string arrays are handled.
			const is_heap_literal_init =
				node.is_heap_array_literal ||
				(node.type.storage_kind === "heap_array" &&
					(node.value.node_type === "array" || node.value.node_type === "range"));
			if (is_heap_literal_init && node.value.node_type === "array") {
				const arr = node.value as ArrayValuesNode;
				const elem_name = node.type.name;
				// A NESTED array's slots are row POINTERS (`struct Array_<T>*`)
				// — the same 8-byte stride as scalars on every supported
				// target, so the buffer shape matches `struct Array_<T>` and
				// the brace list memcpy's the hoisted row temps' pointer values.
				const elem_c = node.type.elem
					? array_elem_c_type(node.type)
					: heap_elem_c_type(elem_name, status);
				const count = arr.values.length;
				if (node.is_static_array_literal) {
					// Static data in the heap-array layout (the header, then
					// the elements), laid out once and never freed.
					status.code += ` = ({ static const struct { struct Array_${elem_name} _h; ${elem_c} _d[${count}L]; } _static_${safe_name} = { { ._vt = 0, .length = ${count}L }, `;
					build_array_values_node(arr, status, nir_array_elements(nir_init, arr));
					status.code += ` }; (struct Array_${elem_name}*)&_static_${safe_name}; });\n`;
					return;
				}
				status.code += `;\n`;
				status.code += array_buffer_c(node, safe_name, elem_name, `${count}L`, elem_c);
				status.code += `${safe_name}->_vt = 0;\n`;
				status.code += `${safe_name}->length = ${count}L;\n`;
				status.code += `memcpy((char *)${safe_name} + sizeof(struct Array_${elem_name}), (${elem_c}[])`;
				build_array_values_node(arr, status, nir_array_elements(nir_init, arr));
				status.code += `, ${count}L * sizeof(${elem_c}));\n`;
				return;
			}
			if (is_heap_literal_init && node.value.node_type === "range") {
				const range = node.value as RangeNode;
				const elem_name = node.type.name;
				const elem_c = heap_elem_c_type(elem_name, status);
				const count = range_count_c(range);
				status.code += `;\n`;
				status.code += array_buffer_c(node, safe_name, elem_name, `${count}L`, elem_c);
				status.code += `${safe_name}->_vt = 0;\n`;
				status.code += `${safe_name}->length = ${count}L;\n`;
				status.code += `memcpy((char *)${safe_name} + sizeof(struct Array_${elem_name}), (${elem_c}[])`;
				build_range_node(range, status);
				status.code += `, ${count}L * sizeof(${elem_c}));\n`;
				return;
			}
			// A hoisted COPY temp for a stack-array variable arg bound to a
			// heap `Array<T>` param: materialise a heap buffer and copy the
			// source stack array's inline elements in. String elements are
			// strdup'd so the copy owns its own heap copies (the source's
			// stack-array cleanup frees its own) — no double-free. Class
			// elements are never copied (see is_heap_array_var_copy).
			if (node.is_heap_array_copy && node.value?.node_type === "value") {
				const src = node.value as ValueNode;
				const src_name = src.value;
				const src_type = type_from_value_node(node.value);
				const elem_name = node.type.name;
				const elem_c = heap_elem_c_type(elem_name, status);
				const count = src_type.length ? parseInt((src_type.length as ValueNode).value || "0") : 0;
				status.code += `;\n`;
				status.code += array_buffer_c(node, safe_name, elem_name, `${count}L`, elem_c);
				status.code += `${safe_name}->_vt = 0;\n`;
				status.code += `${safe_name}->length = ${count}L;\n`;
				if (node.type.elem) {
					// A NESTED source is a heap outer-buffer POINTER: its
					// row-pointer slots sit past the length header. The copy is
					// the raw-array borrow convention — the outer slots are
					// copied, rows are shared (`.set` through a plain nested
					// param writes the caller's rows, exactly like a raw `T[]`
					// param's inline stores).
					status.code += `memcpy((char *)${safe_name} + sizeof(struct Array_${elem_name}), (struct Array_${elem_name} **)((char *)${src_name} + sizeof(struct Array_${elem_name})), ${count}L * sizeof(struct Array_${elem_name} *));\n`;
				} else if (elem_name === "string") {
					status.code += `{ nomen_string* _dst = (nomen_string*)((char *)${safe_name} + sizeof(struct Array_string)); nomen_string* _src = ${src_name}; for (long long _i = 0; _i < ${count}L; _i++) { _dst[_i] = nomen_str_dup(_src[_i]); } }\n`;
				} else {
					status.code += `memcpy((char *)${safe_name} + sizeof(struct Array_${elem_name}), ${src_name}, ${count}L * sizeof(${elem_c}));\n`;
				}
				return;
			}
			// TODO: This should be in more places?? Or apply to more nodes?? Probably
			// in build_node -- if it's a returning node??
			if (
				node.value.node_type === "if" ||
				node.value.node_type === "match" ||
				node.value.node_type === "switch"
			) {
				// Zero-initialized: a `return` inside a branch exits before the
				// join is stored, and its cleanup frees this variable.
				status.code += " = {0};\n";
				const old_return_assign = status.return_assign;
				status.return_assign = safe_name;
				// Mixed string-join ownership normalization: when the join's
				// branches mix owned heap producers (interpolation/concat/
				// string-returning call) with non-owned values (literals,
				// variables, borrows), the inferred type may claim `static`
				// (the literal branch wins the is_static merge), so auto_free
				// would skip the variable and the owned branch's heap result
				// leaks. Flag the branch builds so every non-owned branch value
				// is strdup'd into an owned copy (build_let_node), and record
				// the variable as an owned string so auto_free frees it once at
				// scope exit. All-literal and all-owned joins are unchanged.
				const join_is_string =
					node.type.name === "string" && !node.type.is_view && !node.type.is_array;
				const any_branch_owned =
					join_is_string &&
					(collect_expression_branch_values(node.value).some((v) =>
						is_owned_string_branch_value(v, status),
					) ||
						// A match whose arms alias its scrutinee temp's payload
						// normalizes them at the arm (before the match-end
						// reclaim) — the join result is owned as-is.
						match_arms_alias_payload_yields(node.value));
				const old_join_owned = status.join_needs_owned_string;
				if (any_branch_owned) {
					status.join_needs_owned_string = true;
					if (!status.string_join_owned_vars) status.string_join_owned_vars = new Set();
					status.string_join_owned_vars.add(node.name);
				}
				const old_tuple_join = status.tuple_join_owned;
				const tuple_fields = tuple_local_owned_fields(node, status);
				if (tuple_fields) status.tuple_join_owned = { target: safe_name, fields: tuple_fields };
				build_node(node.value, status);
				status.tuple_join_owned = old_tuple_join;
				status.join_needs_owned_string = old_join_owned;
				status.return_assign = old_return_assign;
			} else if (
				node.value.node_type === "value" &&
				(node.value as ValueNode).value === "null" &&
				node.type.name === "string" &&
				!node.type.is_view &&
				!node.type.is_array
			) {
				// A `null` initializer for a string local zero-initializes the
				// pair — the same treatment as a no-initializer string (the
				// checker only accepts `null` for a nullable type, so `.ptr`
				// is NULL and every free stays a valid no-op). A bare `0`
				// would be a C type error: nomen_string is a struct.
				status.code += ` = {0, 0}`;
			} else {
				status.code += " = ";
				// A FILE-SCOPE fixed-size `string[]` literal must initialize
				// STATICALLY: `nomen_str_dup` calls are rejected in a static
				// initializer. Flag the array-values emission so string
				// literals lower to constant `{ ptr, len }` pairs (globals
				// own nothing and have no scope exit to free them).
				const static_string_array =
					is_stack_array && !status.current_function && node.type.name === "string";
				status.static_string_array_inits = static_string_array;
				// A `var string` declared with a string literal must own a
				// heap-allocated copy: auto_free will free it at scope exit, and
				// freeing a string literal crashes. Emit strdup() (and bump the
				// audit counter) so the literal becomes heap-owned.
				// Likewise, `var string t = s` where `s` is another owned
				// (heap) string in this scope must strdup — otherwise `t` and
				// `s` would alias the same heap block and auto_free would
				// double-free it. Each owned string var must have its own copy.
				// Matches the aarch64 backend's `is_heap_alias` strdup.
				const val_node = node.value as ValueNode;
				const val_is_string_literal =
					node.value.node_type === "value" &&
					val_node.value.length >= 2 &&
					val_node.value.startsWith('"') &&
					val_node.value.endsWith('"');
				const val_is_heap_string_var =
					node.value.node_type === "value" &&
					!val_is_string_literal &&
					(!!status.scoped_declarations.find((d) => d.name === val_node.value) ||
						// A bare value source not declared in ANY C scope is a
						// function parameter (or a global): it is a BORROW of
						// the caller's storage, so the local must take its own
						// heap copy (otherwise scope exit would free the
						// caller's bytes — a use-after-free / bad free).
						!find_decl_in_c_scopes(status, val_node.value));
				// A `string` declaration initialized from a VIEW value
				// (`const string s = v`, incl. a hoisted interpolation
				// `_param_N = v`) materializes an OWNED heap copy bounded by
				// the view's len — never an alias of the source buffer and
				// never a strlen-past-the-end copy. The malloc'd result is
				// reclaimed at scope exit (auto_free treats view-initialized
				// string decls as heap-owned).
				if (
					node.type.is_view &&
					node.type.name === "string" &&
					!is_view_value(node.value, status)
				) {
					// `view string name = "text"`: a borrow of the literal's bytes.
					c_view_string_arg(node.value, status);
				} else if (
					node.type.name === "string" &&
					!node.type.is_view &&
					is_view_value(node.value, status)
				) {
					c_materialize_view_string(node.value, status);
				} else if (
					node.type.name === "string" &&
					!node.type.is_view &&
					!node.type.is_array &&
					(is_string_borrow(node.value) || node.force_owned_string === true) &&
					!!status.force_heap_strings?.has(node.name)
				) {
					// Borrow-INITIALIZED assignee that the force-heap scan proved
					// will later receive a heap value (`b = <borrow>` now, `b = t`
					// somewhere later): the reassign free and the scope-exit free
					// are emitted unconditionally, so `b` must own heap on EVERY
					// path — strdup the borrow into an owned copy at birth. Record
					// the decl so auto_free's borrow test (`is_string_borrow(init)`)
					// doesn't skip the now-owned copy.
					status.code += `nomen_str_dup(`;
					emit_init_value(node.value, nir_init, status);
					status.code += `)`;
					if (!status.c_owned_borrow_inits) status.c_owned_borrow_inits = new Set();
					status.c_owned_borrow_inits.add(node);
					if (!status.heap_strings) status.heap_strings = new Set();
					status.heap_strings.add(node.name);
				} else if (
					node.type.name === "string" &&
					!node.type.is_view &&
					!node.type.is_array &&
					node.value?.node_type === "op" &&
					(node.value as OperationNode).op === "!!"
				) {
					// `var s = r !! "fb"` (ERRORS_PLAN): the coalesce is an
					// OWNED fresh string by construction — the alias arms
					// strdup, the producer arms transfer — so emit it as-is
					// and record the binding as heap-owned (the scope-exit
					// free fires). No extra strdup: the opaque statement
					// expression already yields exactly one owner, and the
					// generic string shapes above cannot classify it.
					emit_init_value(node.value, nir_init, status);
					if (!status.heap_strings) status.heap_strings = new Set();
					status.heap_strings.add(node.name);
				} else if (
					node.type.name === "string" &&
					!node.type.is_view &&
					!node.type.is_array &&
					has_null_chain(node.value)
				) {
					// `var s = p?.nickname` (nullable chaining): the chain is
					// an OWNED-or-NULL string by construction — the guarded
					// value arm strdup's (a producer transfers), the null arm
					// is the fat zero pair (a valid free no-op). Emit as-is
					// and record the binding as heap-owned, mirroring the
					// `!!` shape: the opaque statement expression already
					// yields exactly one owner, and the generic string shapes
					// above cannot classify it.
					emit_init_value(node.value, nir_init, status);
					if (!status.heap_strings) status.heap_strings = new Set();
					status.heap_strings.add(node.name);
				} else if (
					node.type.name === "string" &&
					!node.type.is_view &&
					!node.type.is_array &&
					node.value?.node_type === "op" &&
					(node.value as OperationNode).op === "??"
				) {
					// `var s = p ?? "fb"` (nullable coalesce, no chain): the
					// coalesce is an OWNED string by construction — a
					// producer arm (a call) transfers its fresh buffer, an
					// alias arm (a variable read, a literal) is dup'd into an
					// independently owned copy, on both arms. Emit as-is and
					// record the binding as heap-owned, mirroring the `!!`
					// shape above: the opaque statement expression already
					// yields exactly one owner, and dup'ing it here would
					// leak the producer arm's transferred buffer.
					emit_init_value(node.value, nir_init, status);
					if (!status.heap_strings) status.heap_strings = new Set();
					status.heap_strings.add(node.name);
				} else if (
					node.declaration === "var" &&
					node.type.name === "string" &&
					!node.type.is_view &&
					!node.type.is_array &&
					(val_is_string_literal || val_is_heap_string_var) &&
					!is_borrow_only_string
				) {
					// Move-on-last-use (STRING_PLAN tranche 4): when the pass
					// proved the heap-string source is never read or written
					// again, transfer the pair instead of strdup'ing — the
					// source's auto-free is suppressed via moved_string_vars so
					// exactly one owner frees the bytes. The source must be an
					// OWNED string: a borrow-initialized source (`arr.at(i)`)
					// owns nothing, and freeing the transferred alias would
					// release container memory.
					const source_dec =
						node.value.node_type === "value"
							? status.scoped_declarations.find((d) => d.name === (node.value as ValueNode).value)
							: undefined;
					const source_is_owned =
						!!source_dec &&
						!is_string_borrow(source_dec.value) &&
						!status.string_borrow_vars?.has(source_dec.name);
					// An EXPLICIT `var string b = mv a swap <repl>` is a
					// transfer with revalidation: the pair moves to `b` (no
					// strdup) and `a` is revalidated with the replacement (the
					// generic swap write-back below). Suppress `a`'s auto-free
					// via moved_string_vars — it no longer owns the moved pair.
					const explicit_move_swap =
						node.value.node_type === "value" && !!(node.value as ValueNode).is_moved && !!node.swap;
					// An EXPLICIT `var string? b = mv a` (no swap) transfers the
					// pair too when the donor actually OWNS heap — the generic
					// moved-donor splice above deliberately deferred to this
					// branch. The ownership verdict must run on the UNSPLICED
					// scopes (the predicate classifies through the donor's decl;
					// a concat-initialized local like `own = "h" + "!"` owns
					// fresh heap that neither heap_strings nor the call-only
					// initializer shapes see). A donor that does NOT own
					// (a param/global borrow, rodata, an already-moved var)
					// takes the dup path below and keeps its own free.
					const explicit_move_donor_owns =
						node.value.node_type === "value" &&
						!!(node.value as ValueNode).is_moved &&
						string_var_owns_heap(status, (node.value as ValueNode).value);
					// A donor assigned again later stays declared: its new value is
					// its own (release_moved_donor).
					const donor_stays =
						explicit_move_donor_owns &&
						!!(node.value as ValueNode).donor_reinit &&
						release_moved_donor(node, status);
					if (explicit_move_donor_owns && !donor_stays) {
						// The transfer fires: NOW splice the donor (its free is
						// suppressed — the pair moved).
						splice_decl_from_c_scopes(status, (node.value as ValueNode).value);
					}
					if (
						((node.last_use_move && move_on_last_use_enabled()) ||
							explicit_move_swap ||
							explicit_move_donor_owns) &&
						val_is_heap_string_var &&
						(source_is_owned || explicit_move_donor_owns)
					) {
						if (!donor_stays) {
							if (!status.moved_string_vars) status.moved_string_vars = new Set();
							status.moved_string_vars.add((node.value as ValueNode).value);
						}
						emit_init_value(node.value, nir_init, status);
					} else {
						status.code += `nomen_str_dup(`;
						emit_init_value(node.value, nir_init, status);
						status.code += `)`;
					}
					// The variable owns heap from birth (strdup'd or transferred
					// pair). Record it so a later `s = <this var>` can transfer on
					// last use (string_var_owns_heap) and auto_free's positive
					// term keeps the free even when the initializer shape is no
					// longer classifyable (e.g. the source's decl was spliced
					// between here and scope exit).
					if (!status.heap_strings) status.heap_strings = new Set();
					status.heap_strings.add(node.name);
				} else {
					// Type erasure: when a class pointer is assigned to a
					// simple-typed variable (e.g. `var int v = value` in
					// List.set where value is T=Animal), cast the class
					// pointer to (long) to satisfy C's type system.
					const val_type = type_from_value_node(node.value);
					const val_value = node.value.node_type === "value" ? (node.value as ValueNode).value : "";
					const val_is_class =
						!!status.structs.find((s) => s.name === val_type?.name && s.is_class) ||
						!!status.class_vars?.has(val_value);
					const decl_is_simple = !status.structs.find(
						(s) => s.name === node.type.name && !s.is_simple_type,
					);
					if (val_is_class && decl_is_simple) {
						if (status.class_vars?.has(val_value)) {
							status.suppress_dereference = true;
						}
						status.code += `(long long)`;
						emit_init_value(node.value, nir_init, status);
						status.suppress_dereference = false;
					} else {
						emit_init_value(node.value, nir_init, status);
					}
					status.static_string_array_inits = false;
				}
			}
			// `var X b = mv obj.field swap <rep>`: the field's bytes were
			// copied into `b` above (transferring ownership). Now write the
			// replacement value back into the moved-out field so the field is
			// revalidated — otherwise the field still aliases `b`'s data and
			// the owner would double-free / corrupt it. Mirrors the aarch64
			// backend's decl-swap handling.
			if (
				node.swap &&
				(node.value.node_type === "access" ||
					(node.value.node_type === "value" && node.type.name === "string"))
			) {
				status.code += `;\n`;
				// Re-emit the source expression (e.g. `self->slots`, or the
				// variable name) by building the node into a scratch buffer.
				const saved = begin_code_scratch(status);
				build_node(node.value, status);
				const field_access = end_code_scratch(status, saved);
				status.code += `${field_access} = `;
				// A string moved out of a mv struct's FIELD: the field is
				// uniformly heap (its destroy frees it unconditionally), so a
				// non-owned replacement (`""`) must be strdup'd into an owned
				// copy — storing the raw rodata pair leaves the owner's destroy
				// freeing a foreign pointer (the D3 stale-free) while the moved
				// pair leaks. An already-owned replacement is stored directly.
				let field_owns_string = false;
				if (
					node.type.name === "string" &&
					!node.type.is_array &&
					node.value.node_type === "access"
				) {
					const acc = node.value as AccessNode;
					if (acc.access.node_type === "access_field" && acc.target.node_type === "value") {
						const field_owner = (acc.target as ValueNode).value;
						const field_name = (acc.access as AccessFieldNode).name;
						// Only a `mv` struct's string fields are uniformly
						// heap and freed by its destroy. A tuple/anon temp's
						// fields stay record/binding-based (the dedicated paths
						// own them), so the swap handling must not fire for them.
						const owner_type = type_from_value_node(acc.target);
						const owner_struct = owner_type.name
							? status.structs.find((s) => s.name === owner_type.name && !s.is_simple_type)
							: undefined;
						if (owner_struct && owns_strings_uniformly(owner_struct)) {
							const field_type =
								owner_struct.fields.find((f) => f.name === field_name)?.type ??
								type_from_value_node(acc.access);
							field_owns_string =
								field_type?.name === "string" && !field_type.is_array && !field_type.is_view;
							status.heap_string_fields?.delete(`${field_owner}.${field_name}`);
							if (!status.heap_strings) status.heap_strings = new Set();
							status.heap_strings.add(node.name);
						}
					}
				}
				if (field_owns_string && !is_owned_heap_temp(node.swap, status)) {
					status.code += `nomen_str_dup(`;
					emit_swap_value(node.swap, nir_swap, status);
					status.code += `)`;
				} else {
					emit_swap_value(node.swap, nir_swap, status);
				}
			}
			// A value struct with string fields, initialized from a CALL: the
			// callee's return-boundary normalization made the struct
			// UNIFORMLY heap-owned, so record every string field — scope-exit
			// auto_free frees them, and a later `b.field = …` write sees
			// old_was_heap and reclaims the displaced buffer. (Constructor
			// and mv inits are NOT recorded: construction leaves rodata
			// borrows in the fields, and a mv transfers the source's
			// records.) Recording MUST precede the field overrides below: an
			// override replaces a normalized (heap) field value, and its
			// assignment path frees the displaced buffer only when the record
			// already exists — recording after would leak it.
			record_call_init_string_fields(node, status);
			// STRUCT_PLAN_3 B1 cutover: an OWNING-struct binding whose
			// initializer is a container BORROW accessor (`var p =
			// people.at(i)` — at/first/slice/load) aliases the slot's bytes;
			// the binding's scope-exit destroy frees its string fields
			// UNCONDITIONALLY now, so strdup them here — the binding owns
			// independent copies and the slot keeps its own. (Expression-temp
			// consumers — `people.at(i).name` — are not bindings: they keep
			// the alias and reclaim nothing, the pre-B1 convention. The
			// checker-hoisted `_recv_N` receiver carrier is exactly that —
			// strdup'ing it would hand a `return _recv.field` view a pair the
			// carrier's own cleanup frees.) Mirrors the aarch64 declaration
			// path.
			{
				// A row binding (`const row = g.at_or_panic(i)`) is an array of
				// structs, not a struct value.
				const binding_struct =
					node.type?.is_array || node.type?.is_view
						? undefined
						: status.structs.find(
								(s) => s.name === node.type?.name && !s.is_simple_type && !s.is_class,
							);
				const init_access =
					node.value?.node_type === "access"
						? ((node.value as AccessNode).access as { node_type?: string; name?: string })
						: undefined;
				const is_borrow_accessor_init =
					init_access?.node_type === "access_func" && call_returns_borrow(node.value);
				if (
					binding_struct &&
					owns_strings_uniformly(binding_struct) &&
					is_borrow_accessor_init &&
					!is_borrow_accessor_carrier(node) &&
					// The `List<Own>.at()` pure borrow skips the strdup repair:
					// its scope-exit destroy is suppressed, so privatized string
					// copies would have nothing to free them (a per-binding
					// leak) — the fields alias the slot, which owns them.
					!is_pure_borrow_element_load(node, status)
				) {
					// The declaration statement is still open (its terminator
					// normally rides the override emitters, which cannot fire for
					// an access init) — close it so the strdups land as
					// statements.
					if (!status.code.endsWith(";\n")) status.code += `;\n`;
					// Mirror emit_struct_destroys' free set: direct plain strings,
					// plus — recursively — the strings of nested OWNING struct
					// fields (their destroy walk frees them; a non-mv nested
					// struct's destroy frees nothing here). A nested nullable
					// mv field is flag-guarded like its destroy — the guard
					// WRAPS the nested strings (it is not a dup target itself).
					for (const line of borrow_string_dup_lines(binding_struct, "", safe_name, status)) {
						status.code += line;
					}
				}
				// A func-typed field of a BORROW-accessor binding shares the
				// descriptor with the stored original (only the string fields
				// detach above) — mark the local so its scope-exit func-field
				// dispose is skipped (the free would dangle the container's
				// binding; mirrors the aarch64 declaration path).
				if (binding_struct && is_borrow_accessor_init && !is_borrow_accessor_carrier(node)) {
					if (!status.func_field_borrow_decls) status.func_field_borrow_decls = new Set();
					status.func_field_borrow_decls.add(node.name);
				}
			}
			// An OVERRIDE-CONSTRUCTOR base (`[ .. R(x), f = v ]` — the checker
			// rewrote the literal onto the ctor call) seeded each overridden
			// field with the field's DEFAULT expression: a non-literal default
			// was evaluated fresh at construction and is owned by the struct
			// alone (unrecorded — ctor inits never record), so the override
			// store's displaced-free (keyed on the record) cannot see it.
			// Reclaim it before the raw store. A FORWARDED normalizing base is
			// excluded: its fields were recorded above and the assignment
			// path's old_was_heap free already reclaims the displaced copy.
			const override_ctor_call =
				node.value?.node_type === "func_call" &&
				(node.value as FunctionCallNode).field_overrides?.length &&
				node.type?.name &&
				(node.value as FunctionCallNode).name === node.type.name
					? (node.value as FunctionCallNode)
					: undefined;
			if (override_ctor_call) {
				const override_struct = status.structs.find(
					(s) => s.name === node.type!.name && !s.is_simple_type && !s.is_class,
				);
				if (override_struct) {
					// The ctor-init declaration is still unclosed (the override
					// emitter's terminator closes it) — close it here so the
					// frees land as statements, and skip the duplicate
					// terminator below.
					status.code += `;\n`;
					// B1 cutover: an OWNING struct's override store takes the
					// ownership-normalized lowering (strdup + unconditional
					// displaced free), so the explicit seed reclaim here would
					// double-free — only non-mv structs (raw-ish stores
					// keyed on records) need it.
					if (!owns_strings_uniformly(override_struct)) {
						for (const name of override_displaced_string_fields(
							override_struct,
							override_ctor_call.field_overrides,
							(expr) => is_owned_heap_temp(expr, status),
						)) {
							status.code += `free(${safe_name}.${name}.ptr);\n`;
						}
					}
				}
			}
			// A plain CONSTRUCTOR init (`var Pair p = Pair("x")`): record the
			// string fields whose DEFAULT the constructor evaluated fresh as a
			// heap-mv expression — the struct alone owns the buffer, so
			// scope-exit auto_free reclaims it and a displaced store sees
			// old_was_heap. OVERRIDDEN fields are skipped: the explicit
			// displaced free above reclaims their seed (recording them would
			// double-free it at the override store), and the override store
			// re-records them itself.
			if (
				node.value?.node_type === "func_call" &&
				(node.value as FunctionCallNode).name === node.type?.name &&
				!is_normalized_struct_call(node.value, status)
			) {
				const ctor_struct = status.structs.find(
					(s) => s.name === node.type!.name && !s.is_simple_type && !s.is_class,
				);
				if (ctor_struct) {
					const overridden = new Set(
						(node.value as FunctionCallNode).field_overrides?.map((o) => o.name) ?? [],
					);
					record_ctor_heap_default_fields(
						safe_name,
						ctor_struct,
						status,
						(seed) => is_owned_heap_temp(seed, status),
						overridden,
					);
				}
			}
			// Named-field struct literal overrides (e.g. `[ grow = 2 ]` on a
			// struct whose `grow` field has a declared default) are applied as
			// post-construction field assignments after the constructor call
			// returned. Routing through build_assignment_node means value
			// structs, classes, struct-typed fields, and strings all reuse
			// the existing assignment path.
			if (has_field_overrides(node.value)) {
				emit_field_overrides(
					safe_name,
					node.value,
					build_node,
					status,
					override_ctor_call ? "" : ";\n",
					";\n",
				);
			}
		}
	}
}

/**
 * When a class-typed variable captures the result of a call that also
 * received a same-type class temporary as a non-mv arg (the hoisted
 * `_param_N` for e.g. `Box(5)`), the callee may return that very instance
 * (e.g. `return x ?? fallback`). The result variable supersedes the
 * temporary, so drop it from scoped_declarations to consolidate to a single
 * owner. WHICH temporaries are superseded is the shared decision in
 * `build_common/temp_anchor_consolidation.ts`; this side's action is
 * removing them from C scope bookkeeping.
 */
function consolidate_temp_anchors(
	status: BuildStatus,
	call_node: FunctionCallNode,
	result_type_name: string,
) {
	for (const pname of superseded_param_temp_names(status, call_node, result_type_name)) {
		const di = status.scoped_declarations.findIndex((d) => d.name === pname);
		if (di === -1) continue;
		status.scoped_declarations.splice(di, 1);
	}
}

function build_function_type_declaration(node: DeclarationNode, status: BuildStatus) {
	// The owns flag goes ahead of the local's own declaration, which may
	// still be open (its initializer is emitted after this).
	let owned_flag: string | undefined;
	if (closure_needs_flag(node) && status.current_function) {
		owned_flag = `_closure_owned_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		status.code += `unsigned char ${owned_flag} = ${node.closure_init_owned ? 1 : 0};\n`;
	}
	// If the value is a FunctionNode (a lambda), build it as a regular
	// function definition at file scope (hoisted out of the expression —
	// see build_lambda_value). The "declaration" is the definition itself:
	// no local is emitted, and uses of the name resolve to the function.
	if (node.value && node.value.node_type === "func") {
		const lambda = node.value as FunctionNode;
		if (lambda.captures?.length || node.lambda_is_value) {
			// A capturing (or reassigned) declaration-lambda: the variable holds a heap
			// descriptor, because a direct call cannot pass the env (the
			// checker re-routes calls to it through the value path). Rename
			// the lambda's emission so it cannot collide with the slot's C
			// name, then declare the slot and register it for scope-exit
			// free-if-owned.
			// The base is the checker's scoped label (`<parent>_<name>`) when
			// the lambda is local to a function; kept on the node so a second
			// build of the same tree does not append the suffix twice.
			const holder = lambda as unknown as { closure_base_label?: string };
			holder.closure_base_label ??= lambda.label_name ?? lambda.name;
			lambda.label_name = `${holder.closure_base_label}_closure`;
			ensure_closure_runtime(status);
			status.code += `struct nomen_closure *${c_function_name(node.name)} = `;
			build_lambda_value(lambda, status, true);
			status.code += `;\n`;
			register_closure_local(node, status, owned_flag);
			return;
		}
		build_lambda_value(lambda, status, false);
		return;
	}

	// Otherwise, generate a closure-descriptor declaration
	// (CLOSURE.md): `struct nomen_closure *f = <descriptor>;` —
	// the value is a static (thunk-backed) descriptor for a named function,
	// or a lambda descriptor via build_node's func case.
	ensure_closure_runtime(status);
	status.code += `struct nomen_closure *${c_function_name(node.name)}`;
	if (node.value) {
		status.code += " = ";
		const resolved = (node.value as unknown as { resolved_function?: FunctionNode })
			.resolved_function;
		if (node.value.node_type === "value" && resolved) {
			status.code += materialize_func_value(resolved, status);
		} else {
			build_node(node.value, status);
		}
	}
	// A func local initialized from a capturing lambda, from another mv
	// closure, or from a CALL/access expression (`var func (out int) f =
	// make()` — a closure factory, direct or method/trait-dispatched) holds a
	// heap descriptor it must free at scope exit (CLOSURE.md Phase 2c). The
	// source of a mv-transfer is spliced so the backends don't also free
	// it. An expression result is conservatively owned: the free-if-owned
	// arm passes static descriptors through untouched.
	const value_is_capturing_lambda =
		node.value?.node_type === "func" && !!(node.value as FunctionNode).captures?.length;
	const value_is_moved_closure =
		node.value?.node_type === "value" && !!(node.value as ValueNode).is_moved;
	const value_is_owned_expr = !!node.value && node.value.node_type !== "value";
	// A local that starts on a static descriptor and is later given a closure
	// it owns (`g = make_adder(2)`) frees that one at scope exit too.
	if (value_is_moved_closure) {
		splice_decl_from_c_scopes(status, (node.value as ValueNode).value);
	}
	if (
		value_is_capturing_lambda ||
		value_is_moved_closure ||
		value_is_owned_expr ||
		owns_its_closures(node) ||
		closure_needs_flag(node)
	) {
		register_closure_local(node, status, owned_flag);
	}
}

/**
 * The scope-exit registration of each func local, by declaration: a local
 * whose closure was moved out is re-registered when it is given a new one
 * (build_assignment_node).
 */
export const closure_registrations = new WeakMap<
	DeclarationNode,
	{ frame: DeclarationNode[]; decl: DeclarationNode }
>();

/**
 * Register a func local for its scope-exit free. One that holds owned and
 * borrowed closures at different points also gets a flag saying which it
 * holds now, and the free is guarded on it.
 */
function register_closure_local(
	node: DeclarationNode,
	status: BuildStatus,
	owned_flag: string | undefined,
): void {
	const decl = new DeclarationNode(
		node.start,
		node.visibility,
		node.declaration,
		node.name,
		new Type("func"),
	);
	decl.closure_owned_flag = owned_flag;
	status.scoped_declarations.push(decl);
	closure_registrations.set(node, { frame: status.scoped_declarations, decl });
}

/**
 * The C element type for a heap `Array_<T>` buffer's inline data region
 * (`T`, `struct T` for a value struct, or `struct T*` for a class element).
 */
export function heap_elem_c_type(elem_name: string, status: BuildStatus): string {
	const elem_struct = status.structs.find((s) => s.name === elem_name);
	if (elem_struct?.is_class) return `struct ${elem_name}*`;
	if (elem_struct && !elem_struct.is_simple_type) return `struct ${elem_name}`;
	return c_type(elem_name);
}

/**
 * The element count of a static range (`1..4` → 3). Dynamic-bound ranges
 * return 0 — they are not heap-wrapped (see the range-literal heap path).
 */
function range_count_c(range: RangeNode): number {
	const start = evaluate_constant(range.left_value);
	const end = evaluate_constant(range.right_value);
	if (start !== undefined && end !== undefined) return end - start;
	return 0;
}

/**
 * Point `name` at a new `Array_<T>` buffer for `count` elements: a `malloc`,
 * or, for a borrowed call-argument temp (`stack_buffer`), a block in this
 * frame, which auto-free leaves alone.
 */
function array_buffer_c(
	node: DeclarationNode,
	name: string,
	elem_name: string,
	count: string,
	elem_c: string,
): string {
	const bytes = `sizeof(struct Array_${elem_name}) + ${count} * sizeof(${elem_c})`;
	if (node.stack_buffer) {
		return (
			`_Alignas(16) unsigned char ${name}_buf[${bytes}];\n` +
			`${name} = (struct Array_${elem_name}*)${name}_buf;\n`
		);
	}
	return `${name} = malloc(${bytes});\n`;
}

/**
 * Whether a moved donor has to record the move at run time: an enum (its tag
 * does), or a `mv` struct or string declared outside the block that moves it,
 * which the paths around that block still own.
 */
function owning_flagged_donor(value: BaseNode, status: BuildStatus): boolean {
	if (moved_enum(value as ValueNode, status)) return true;
	const type = type_from_value_node(value);
	if (!type?.name || type.is_array || type.is_nullable) return false;
	const name = mono_type_name(type);
	if (name.startsWith("_Tuple_") || name.startsWith("_Anon_")) return false;
	const hit = find_decl_in_c_scopes(status, (value as ValueNode).value);
	const innermost = status.c_scope_stack?.at(-1) ?? status.scoped_declarations;
	if (hit?.frame === innermost) return false;
	return !!status.structs.find((s) => s.name === name && s.is_owning && !s.is_class);
}

/**
 * Invalidate the donor of `const t = mv x` in place instead of dropping it
 * from scope tracking. Returns false when the donor has no run-time moved
 * state (the caller splices it).
 */
function release_moved_donor(node: DeclarationNode, status: BuildStatus): boolean {
	const donor = (node.value as ValueNode).value;
	const hit = find_decl_in_c_scopes(status, donor);
	const decl = hit?.frame[hit.index];
	if (!decl || decl.type?.is_ref || decl.type?.is_view) return false;
	if (decl.type?.storage_kind === "heap_array") {
		const cleared = release_moved_heap_array(node.value!, status);
		if (cleared) {
			status.pending_mv_owns_sets ??= [];
			status.pending_mv_owns_sets.push(`${cleared} = NULL;`);
			return true;
		}
		// release_moved_heap_array spliced it already.
		return true;
	}
	if (moved_enum(node.value as ValueNode, status)) return true;
	const flag = status.c_mv_owns_flags?.get(donor);
	if (!flag) return false;
	status.pending_mv_owns_sets ??= [];
	if (decl.type?.name === "string" && !decl.type.is_array) {
		status.pending_mv_owns_sets.push(`${c_function_name(donor)}.ptr = NULL;`);
	} else {
		status.pending_mv_owns_sets.push(`${flag} = 1;`);
	}
	return true;
}
