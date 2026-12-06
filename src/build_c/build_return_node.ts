import emit_field_overrides, {
	has_field_overrides,
	hoist_field_overrides,
} from "../build/emit_field_overrides.ts";
import { is_normalized_struct_call } from "../build_common/call_init_string_fields.ts";
import { override_return_string_fields } from "../build_common/ctor_return_owned.ts";
import { override_displaced_string_fields } from "../build_common/ctor_return_owned.ts";
import ctor_return_owned_string_fields from "../build_common/ctor_return_owned.ts";
import { struct_needs_auto_destroy } from "../build_common/destroy_analysis.ts";
import { direct_string_fields, owns_strings_uniformly } from "../build_common/has_string_fields.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { has_null_chain } from "../build_common/null_chain.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import { has_flag_name, is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import {
	collect_expression_branch_values,
	is_owned_string_branch_value,
	match_arms_alias_payload_yields,
} from "../build_common/string_return_analysis.ts";
import { is_string_borrow } from "../build_common/string_return_analysis.ts";
import tuple_return_owned_element from "../build_common/tuple_return_owned_element.ts";
import type { NirExpr } from "../nir/nir.ts";
import AccessNode from "../nodes/AccessNode.ts";
import AnonStructNode from "../nodes/AnonStructNode.ts";
import ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import ReturnNode from "../nodes/ReturnNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import build_array_values_node from "./build_array_values_node.ts";
import { emit_nursery_joins_on_return_c } from "./build_async_block_node.ts";
import { pointer_element_c_type } from "./build_index_node.ts";
import build_node from "./build_node.ts";
import { is_owned_heap_temp } from "./build_operation_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { emit_expr_from_nir, nir_array_elements } from "./emit_nir.ts";
import array_elem_c_type from "./utils/array_elem_c_type.ts";
import c_function_name from "./utils/c_function_name.ts";
import { reclaim_all_c_scopes } from "./utils/c_scope.ts";
import { c_typedef_name } from "./utils/c_type.ts";
import c_type from "./utils/c_type.ts";
import { materialize_func_value } from "./utils/closure.ts";
import { begin_code_scratch, end_code_scratch } from "./utils/code_scratch.ts";
import emit_allocations from "./utils/emit_allocations.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import { c_materialize_view_string, is_view_value } from "./utils/view_value.ts";

/**
 * Emit a return VALUE expression. Under NIR-driven emission the lowered
 * `NirExpr` rides in and descends through `emit_expr_from_nir` (the
 * expression seam); without one — or if the lowered expr doesn't carry this
 * exact AST node (from_ast is 1:1, so that can't happen) — it is exactly the
 * historical `build_node(value)`. Every semantic decision (borrow
 * normalization, strdup rules, join-slot routing) stays on the AST node in
 * the builder.
 */
function emit_return_value(
	value: BaseNode,
	nir_value: NirExpr | null | undefined,
	status: BuildStatus,
): void {
	// A bare named function / declaration-lambda returned from a func-typed
	// return (`return five`): the value must be the function's closure
	// DESCRIPTOR (CLOSURE.md), not its raw code address. The checker stamps
	// resolved_function on the value node (check_value_node).
	const resolved_func =
		value.node_type === "value" && status.function_return_type?.name === "func"
			? (value as unknown as { resolved_function?: FunctionNode }).resolved_function
			: undefined;
	if (resolved_func) {
		status.code += materialize_func_value(resolved_func, status);
		return;
	}
	// A nullable CHAIN value (`return p?.score`): the chain's
	// statement-expression writes the hidden `_ret_has` out-param from its
	// own hop tests — the flag protocol points it at the caller's out-param
	// for BOTH the AST and the NIR seam (the chain node routes back to
	// build_node from either).
	const chain_returns_nullable =
		(has_null_chain(value) || is_nullable_call_value(value, status)) &&
		!!status.nullable_ret_has_param &&
		(is_nullable_struct_type(status.function_return_type, status) ||
			is_nullable_scalar_type(status.function_return_type, status));
	const old_chain_flag = status.current_nullable_call_flag;
	if (chain_returns_nullable) {
		status.current_nullable_call_flag = `(*${status.nullable_ret_has_param})`;
	}
	if (nir_value && nir_value.node === value) {
		emit_expr_from_nir(nir_value, status);
	} else {
		build_node(value, status);
	}
	status.current_nullable_call_flag = old_chain_flag;
}

/**
 * A `return` always returns from the function, even inside a branch of an
 * `if`/`match`/`switch` used as a value (`const n = match r { case .fail {
 * return -1 } ... }`) — only `let` yields a branch's value. The join target
 * (return_assign and its size/flag companions) belongs to the enclosing
 * branch, so it is cleared while the return builds.
 */
export default function build_return_node(
	node: ReturnNode,
	status: BuildStatus,
	nir_value?: NirExpr | null,
) {
	const saved = {
		return_assign: status.return_assign,
		return_assign_size: status.return_assign_size,
		return_assign_struct_size: status.return_assign_struct_size,
		return_assign_flag: status.return_assign_flag,
		return_assign_flag_offset: status.return_assign_flag_offset,
	};
	status.return_assign = undefined;
	status.return_assign_size = undefined;
	status.return_assign_struct_size = undefined;
	status.return_assign_flag = undefined;
	status.return_assign_flag_offset = undefined;
	try {
		build_function_return(node, status, nir_value);
	} finally {
		Object.assign(status, saved);
	}
}

function build_function_return(node: ReturnNode, status: BuildStatus, nir_value?: NirExpr | null) {
	// Evaluate override values into temporaries before the base lands in the
	// return slot (see hoist_field_overrides).
	hoist_field_overrides(node.value, build_node, status, ";\n");
	// For a nullable return type (struct or scalar), the callee signals
	// null-ness to the caller through the hidden `*_ret_has` out-parameter
	// (0 = null, 1 = value). Detect once: a bare `return` (void) only fires
	// for non-nullable returns (the type system rejects it), so just
	// `return null` vs value.
	const ret_has = status.nullable_ret_has_param;
	const returns_nullable_struct = !!ret_has;
	const ret_is_null =
		returns_nullable_struct &&
		(!node.value ||
			(node.value.node_type === "value" && (node.value as ValueNode).value === "null"));
	if (returns_nullable_struct) {
		// For `return null`, signal null and return an uninitialised temp —
		// the caller won't read the value (the flag is 0). For a real value,
		// signal non-null first so the return path below is free to use
		// _return_val normally — unless the returned value is ITSELF a
		// nullable local/param/field, whose companion `_has` flag must be
		// FORWARDED (hardcoding 1 would turn a returned null into non-null).
		if (ret_is_null) {
			emit_nursery_joins_on_return_c(status);
			reclaim_all_c_scopes(status);
			status.code += `*${ret_has} = 0;\n`;
			if (
				status.function_return_type &&
				is_nullable_scalar_type(status.function_return_type, status)
			) {
				status.code += `return (${c_type(status.function_return_type.name)})0;\n`;
			} else {
				status.code += `return (struct ${status.function_return_type!.name}){0};\n`;
			}
			return;
		}
		// A returned nullable CALL (`return self.find(k)`) writes the flag
		// itself: emit_return_value hands it our `_ret_has` out-param.
		if (!is_nullable_call_value(node.value, status)) {
			const forwarded_flag = nullable_flag_expr_of_value(node.value, status);
			status.code += `*${ret_has} = ${forwarded_flag ?? "1"};\n`;
		}
	}
	// ERRORS_PLAN unit result (`out ! E`): there is no success VALUE. A bare
	// `return` is success; a `return <value>` in a unit-result function
	// (unit_discard — `return load(p)!`) evaluates the expression for its
	// effects. Both construct the ok case. (The checker appends a trailing
	// bare return to unit-result bodies, so fall-through succeeds through
	// this same path.)
	const unit_ret_enum = status.function_return_type?.name
		? status.enums.find((e) => e.name === status.function_return_type!.name)
		: undefined;
	const unit_ok_return = () => {
		emit_nursery_joins_on_return_c(status);
		reclaim_all_c_scopes(status);
		// Braced: sibling returns in the same C block each declare
		// `_return_val` (a bare `return` and an explicit `.ok` return).
		status.code += `{ struct ${unit_ret_enum!.name} _return_val = ${unit_ret_enum!.name}_ok_init();\n`;
		status.code += `return _return_val; }\n`;
	};
	if (unit_ret_enum?.template_name === "UnitResult" && node.unit_discard && node.value) {
		// `return <value>` in a unit-result function: evaluate for effect,
		// then succeed. (An explicit `.ok`/`.fail` value is a UnitResult
		// itself and rides the ordinary value path below.)
		emit_allocations(node.value, status);
		emit_return_value(node.value, nir_value, status);
		status.code += `;\n`;
		unit_ok_return();
		return;
	}

	if (!node.value) {
		if (unit_ret_enum?.template_name === "UnitResult") {
			unit_ok_return();
			return;
		}
		emit_nursery_joins_on_return_c(status);
		reclaim_all_c_scopes(status);
		if (status.return_assign) {
			status.code += `${status.return_assign} = 0;\n`;
		} else if (status.current_function_name?.toLocaleLowerCase() === "main") {
			// C's main returns int; a bare Nomen `return` (void) lowers to `return 0;`
			// — ENTRY main only: `current_function_name` is the emission label,
			// so a nested main (label `main_main`) takes the plain `return;`.
			status.code += `return 0;\n`;
		} else {
			status.code += `return;\n`;
		}
		return;
	}

	// Array return: C can't return arrays by value. The local stack array
	// (e.g. `struct Box *arr[N]`) must be copied into a heap-allocated
	// Array_<T> buffer (header struct + inline data) and the pointer returned.
	// Determine the array length BEFORE removing the decl from
	// scoped_declarations (we need to read its initializer / type length).
	const ret_type = status.function_return_type || node.type;
	let return_array_len = 0;
	let return_array_var = "";
	if (ret_type?.is_array && node.value.node_type === "array") {
		// Returning an array literal directly (e.g. `return [1, 2, 3]`).
		// C can't return arrays by value, so materialize the literal into a
		// temp stack array; the heap-allocate-and-copy path below then moves
		// it into an Array_<T> buffer and returns the pointer (mirrors how a
		// `var nums = [1, 2, 3]` declaration lowers to `long nums[3]`). A
		// NESTED literal's slots are row pointers, so the staging (and the
		// heap copy) uses the row-pointer slot type.
		const arr = node.value as ArrayValuesNode;
		return_array_len = arr.values.length;
		return_array_var = "_return_array";
		const elem_struct = status.structs.find((s) => s.name === ret_type.name && !s.is_simple_type);
		const elem_is_class = !!elem_struct?.is_class;
		const elem_c_type = ret_type.elem
			? array_elem_c_type(ret_type)
			: elem_is_class
				? `struct ${ret_type.name}*`
				: c_type(ret_type.name);
		status.code += `${elem_c_type} ${return_array_var}[${return_array_len}] = `;
		build_array_values_node(arr, status, nir_array_elements(nir_value, arr));
		status.code += ";\n";
	} else if (ret_type?.is_array && node.value.node_type === "value") {
		return_array_var = (node.value as ValueNode).value;
		const decl = status.scoped_declarations.find((d) => d.name === return_array_var);
		// A variable already holding a heap `Array<T>` buffer (a struct
		// element literal is materialized on the heap at its binding) is
		// returned as is, never copied.
		const heap_var = !!status.heap_array_vars?.has(c_function_name(return_array_var));
		if (heap_var) {
			return_array_len = 0;
		} else if (decl?.value?.node_type === "array") {
			return_array_len = (decl.value as ArrayValuesNode).values.length;
		} else if (
			decl?.type?.length &&
			decl.type.storage_kind !== "heap_array" &&
			// A fixed-array local bound from a call (`var o = make()`) or a copy
			// is already a heap `Array<T>` buffer, not a stack `T[N]`: return it
			// as is, like a heap `Array<T>`.
			!status.heap_array_vars?.has(c_function_name(return_array_var))
		) {
			// (A heap `Array<T>` — an owned `mv` param — is returned as is.)
			try {
				return_array_len = parseInt((decl.type.length as unknown as ValueNode).value || "0");
			} catch {
				return_array_len = 0;
			}
		}
	}

	// HACK: This needs more work to map return values to declarations
	// Remove the return value from scoped_declarations so it won't be disposed.
	// Capture the declaration FIRST (searching the whole scope stack, since a
	// return inside an if/while sub-scope may reference a variable declared in
	// an enclosing frame): a later borrow check (returns_borrow_var) needs to
	// know whether the returned variable is an owned local vs. a
	// parameter/borrow, and this splice removes the decl so a subsequent lookup
	// would mis-classify every local return as a parameter. The splice itself
	// only affects the current frame (an outer-frame decl is left for its own
	// scope-exit cleanup, which is dead code after a return anyway).
	let returned_value_decl: DeclarationNode | undefined;
	// The returned string local's runtime move-flag (see c_mv_owns_flags):
	// when set, the declaration STAYS in its scope frame and the flag marks
	// the transfer instead of a build-time splice — the splice is static, but
	// the move is conditional (the return may sit in a branch), so sibling
	// return paths / break paths must still see (and free) the local.
	let moved_string_flag: string | undefined;
	// The returned variable's RECORDED string fields (snapshot taken before the
	// transfer-drop below): a recorded field's buffer transfers to the caller
	// raw (owned), while an UNRECORDED field may hold rodata/borrowed bytes the
	// caller cannot free — the struct-return normalization below strdups those
	// into _return_val so the returned value is uniformly heap-owned.
	let returned_recorded_string_fields: Set<string> | undefined;
	if (node.value.node_type === "value") {
		const value = (node.value as ValueNode).value;
		returned_value_decl = find_decl_across_scopes(value, status);
		// An owning `mv` struct local carries the same flag: a `return a`
		// in a branch must leave `a` in its frame, or the paths that return
		// something else never destroy it.
		const returned_struct = returned_value_decl?.type?.is_array
			? undefined
			: status.structs.find(
					(s) => s.name === returned_value_decl?.type?.name && !s.is_class && !s.is_generic,
				);
		const returns_flagged_local =
			!!returned_value_decl &&
			!returned_value_decl.type?.is_array &&
			!returned_value_decl.type?.is_view &&
			(returned_value_decl.type?.name === "string" ||
				(returned_struct?.is_owning === true &&
					!returned_struct.name.startsWith("_Tuple_") &&
					!returned_struct.name.startsWith("_Anon_")));
		// A struct local declared in the frame the return sits in needs no
		// flag (no sibling path can reach its cleanup): keep the plain splice.
		const struct_in_return_frame =
			returned_value_decl?.type?.name !== "string" &&
			status.scoped_declarations.includes(returned_value_decl as DeclarationNode);
		moved_string_flag =
			returns_flagged_local && !struct_in_return_frame
				? status.c_mv_owns_flags?.get(value)
				: undefined;
		// Splice the returned declaration from whichever scope frame holds it
		// — a return inside an if/while body references enclosing-frame
		// locals, and leaving it there would have the return-path reclaim
		// (reclaim_all_c_scopes) free the value being returned. A flagged
		// string local keeps its declaration: the flag set (below, before the
		// reclaim) makes THIS path's cleanup skip the free while paths that
		// skipped the return still reclaim.
		if (!moved_string_flag) {
			const frames = [status.scoped_declarations, ...(status.c_scope_stack ?? [])];
			for (const frame of frames) {
				const di = frame.indexOf(returned_value_decl as DeclarationNode);
				if (di !== -1) {
					frame.splice(di, 1);
					break;
				}
			}
		}
		// The returned struct's bytes — including its string-field pointers —
		// transfer to the caller (sret copy): drop any heap-string-field
		// records so the scope-exit / auto-free passes don't free them.
		if (status.heap_string_fields?.size) {
			const prefix = `${value}.`;
			for (const key of Array.from(status.heap_string_fields)) {
				if (key.startsWith(prefix)) {
					returned_recorded_string_fields ??= new Set<string>();
					returned_recorded_string_fields.add(key.slice(prefix.length));
					status.heap_string_fields.delete(key);
				}
			}
		}
	}

	// STRUCT_PLAN_3 B4 — a value-struct conformer returned from a
	// trait-typed function boxes at the return boundary (T4: handles at
	// every trait position). The bare-local splice above already
	// transferred the donor's ownership to the return value; strdup its
	// UNRECORDED string fields in place (recorded ones transfer raw — the
	// box's destroy frees every string field it holds), mv the bytes into
	// a malloc'd box, and return the handle. A fresh call result builds
	// into a stack temp and is strdup'd wholesale.
	{
		const ret_type_here = status.function_return_type || node.type;
		const ret_trait_here = status.traits.find((t) => t.name === ret_type_here?.name);
		const val_t = type_from_value_node(node.value);
		const val_struct =
			ret_trait_here && val_t?.name
				? status.structs.find(
						(st) => st.name === val_t.name && !st.is_simple_type && !st.is_class && !st.is_generic,
					)
				: undefined;
		if (ret_trait_here && !ret_type_here.is_view && !ret_type_here.is_array && val_struct) {
			// A mv struct's direct string fields are uniformly heap; the
			// mv transfers them to the box (strdup'ing would orphan the
			// donor's copy — LEAK). Mirrors the C declaration boxing.
			const strdup_string_fields =
				!owns_strings_uniformly(val_struct) &&
				!val_struct.functions.some((f) => f.name === "#destroy") &&
				struct_needs_auto_destroy(val_struct, status);
			const string_fields = strdup_string_fields ? direct_string_fields(val_struct) : [];
			if (node.value.node_type === "value") {
				const donor = (node.value as ValueNode).value;
				const unrecorded = string_fields.filter(
					(f) => !returned_recorded_string_fields?.has(f.name),
				);
				if (unrecorded.length > 0) {
					status.code += `{ struct ${val_struct.name} *_src = (struct ${val_struct.name} *)&${donor}; `;
					for (const f of unrecorded) {
						status.code += `_src->${f.name} = nomen_str_dup(_src->${f.name}); `;
					}
					status.code += `};\n`;
				}
				status.code += `struct ${val_struct.name} *_ret_box = (struct ${val_struct.name} *)malloc(sizeof(struct ${val_struct.name}));\n`;
				status.code += `*_ret_box = ${donor};\n`;
				status.code += `struct ${ret_trait_here.name} *_return_val = (struct ${ret_trait_here.name} *)_ret_box;\n`;
			} else {
				status.code += `struct ${val_struct.name} _ret_box_val = `;
				emit_return_value(node.value, nir_value, status);
				status.code += `;\n`;
				for (const f of string_fields) {
					status.code += `_ret_box_val.${f.name} = nomen_str_dup(_ret_box_val.${f.name});\n`;
				}
				status.code += `struct ${val_struct.name} *_ret_box = (struct ${val_struct.name} *)malloc(sizeof(struct ${val_struct.name}));\n`;
				status.code += `*_ret_box = _ret_box_val;\n`;
				status.code += `struct ${ret_trait_here.name} *_return_val = (struct ${ret_trait_here.name} *)_ret_box;\n`;
			}
			emit_nursery_joins_on_return_c(status);
			reclaim_all_c_scopes(status);
			status.code += `return _return_val;\n`;
			return;
		}
	}

	// Array return path: heap-allocate the Array_<T> buffer, copy the stack
	// array's elements into it, auto-free remaining scope locals, then return.
	// A NESTED value return (`return g` where g is a nested local) skips this
	// path entirely: g's value is ALREADY the heap outer-buffer pointer — the
	// generic expression path below returns (transfers) it directly.
	if (
		ret_type?.is_array &&
		return_array_var &&
		return_array_len > 0 &&
		!(ret_type.elem && node.value.node_type === "value")
	) {
		const elem_name = ret_type.name;
		const array_struct = `Array_${elem_name}`;
		const elem_struct = status.structs.find((s) => s.name === elem_name && !s.is_simple_type);
		const elem_is_class = !!elem_struct?.is_class;
		const elem_c_type = ret_type.elem
			? array_elem_c_type(ret_type)
			: elem_is_class
				? `struct ${elem_name}*`
				: c_type(elem_name);
		status.code += `struct ${array_struct}* _return_val = malloc(sizeof(struct ${array_struct}) + ${return_array_len} * sizeof(${elem_c_type}));\n`;
		status.code += `_return_val->length = ${return_array_len};\n`;
		status.code += `${elem_c_type}* _return_data = (${elem_c_type}*)((char*)_return_val + sizeof(struct ${array_struct}));\n`;
		status.code += `for (long _i = 0; _i < ${return_array_len}; _i++) _return_data[_i] = ${return_array_var}[_i];\n`;
		emit_nursery_joins_on_return_c(status);
		reclaim_all_c_scopes(status);
		status.code += `return _return_val;\n`;
		return;
	}

	// Build the return value expression, then auto-free, then return.
	// The return value is stored in a temp so that temporaries used in the
	// expression can be freed before the actual return (otherwise they leak).
	const old_return_assign = status.return_assign;
	if (old_return_assign) {
		emit_allocations(node.value, status);
		status.code += `${old_return_assign} = `;
		emit_return_value(node.value, nir_value, status);
		status.code += `;\n`;
		if (moved_string_flag) {
			status.code += `${moved_string_flag} = 1;\n`;
		}
		reclaim_all_c_scopes(status);
	} else if (
		(status.function_return_type?.name ?? node.type?.name) === "void" &&
		!node.type?.is_array
	) {
		// A VOID expression in return position (an arrow-body lambda whose
		// single statement calls a void function — e.g. `() => ch.send(1)`).
		// There is no value to carry: emit the call as a statement and
		// return. (Falling through would declare `_return_val` as `long`
		// from the `c_type(name || "int")` fallback and return a void
		// value — a C type error.)
		emit_allocations(node.value, status);
		emit_return_value(node.value, nir_value, status);
		status.code += `;\n`;
		emit_nursery_joins_on_return_c(status);
		reclaim_all_c_scopes(status);
		status.code += `return;\n`;
	} else {
		emit_allocations(node.value, status);
		// Use the function's declared return type for the _return_val temp.
		// The expression type (node.type) may differ when type erasure is in
		// play (e.g. List<Animal>.pop returns T=Animal, but the expression
		// `self.items.move_int(idx)` returns int/long from HandleBuffer's
		// type-erased storage). Fall back to node.type if function_return_type
		// is not available.
		const ret_type = status.function_return_type || node.type;
		// Monomorphize generic return types: `List<int>` → `List_int`.
		const mono_ret_name = mono_type_name(ret_type);
		const return_struct = status.structs.find((s) => s.name === mono_ret_name && !s.is_simple_type);
		// A `ptr T` return is a bare machine word (the pointee's address) —
		// never a struct value: the element-borrow primitive returns the SLOT
		// pointer, and a value-copy classification would deref-copy the row
		// and return a pointer to a dead temp (docs/HANDLERS.md Stage 4).
		const is_struct = !!return_struct && !ret_type.is_pointer;
		const return_is_class = !!return_struct?.is_class;
		const return_trait = status.traits.find((t) => t.name === ret_type.name);
		// Class returns are pointers; struct returns are by-value. A `view T`
		// return is the universal nomen_view (ptr, len) struct, by value. A
		// trait-typed return is a pointer to a heap-allocated, vtable-bearing
		// struct (a class instance or a boxed value struct that conforms to
		// the trait) — without the `*`, the bare typedef would be initialised
		// as a value from `0L` or `load_int()`'s long, neither of which is a
		// struct value.
		// An `Array<T>` return type (parse-rewritten to `{name: T, is_array:
		// true}`) is a heap `struct Array_<T>*` pointer when it reaches this
		// fall-through path: the stack-array-to-heap-copy path above already
		// `return`ed for literal / fixed-size-declaration returns, so the only
		// `is_array` cases left are returning an existing heap-array pointer
		// (a variable from `Array.with(...)`, or a call to another
		// `Array<T>`-returning function). Emit the matching pointer type so
		// the `_return_val` temp matches the function signature — without
		// this, the temp falls through to `c_type(elem)` (e.g. `long`), which
		// round-trips on 64-bit but is a type mismatch and breaks 32-bit /
		// generates implicit-conversion warnings.
		const type_prefix = ret_type.is_array
			? `struct Array_${ret_type.name}* `
			: ret_type.is_pointer
				? `${
						status.traits.find((t) => t.name === ret_type.name)
							? `struct ${ret_type.name}`
							: pointer_element_c_type(ret_type, status)
					}* `
				: ret_type.is_view
					? "nomen_view "
					: is_struct
						? return_is_class
							? `struct ${mono_ret_name}* `
							: `struct ${mono_ret_name} `
						: return_trait
							? `struct ${ret_type.name}* `
							: c_type(ret_type.name || "int");
		// Match/switch/if are statements in C, not expressions — `_return_val
		// = switch(...)` is invalid. Declare _return_val uninitialised, set
		// return_assign so each branch's LetNode/ReturnNode assigns to it,
		// then return it.
		if (
			node.value.node_type === "match" ||
			node.value.node_type === "switch" ||
			node.value.node_type === "if"
		) {
			// Trait-boxing join (FOLLOWUP "return <computed concrete> from a
			// trait-returning function inside a switch/match/if join"): the
			// join's branches produce a CONCRETE value struct, but the slot
			// the direct-expression box branch declares is the TRAIT pointer —
			// assigning a struct value to it is a C type error, and the raw
			// bytes are not a handle anyway. Declare the slot with the CONCRETE
			// struct type, let the branches assign it by value, then box the
			// winner at the join point (same malloc + strdup contract as the
			// direct-expression box branch above). The conformer comes from the
			// BRANCH VALUES (the checker leaves the join expression's own type
			// unstamped in return position).
			const join_branch_values = collect_expression_branch_values(node.value);
			const first_branch_type = join_branch_values.length
				? type_from_value_node(join_branch_values[0])?.name
				: undefined;
			const uniform_branch_type =
				first_branch_type &&
				join_branch_values.every((v) => type_from_value_node(v)?.name === first_branch_type);
			const join_val_struct =
				return_trait && !ret_type.is_view && !ret_type.is_array && uniform_branch_type
					? status.structs.find(
							(st) =>
								st.name === first_branch_type &&
								!st.is_simple_type &&
								!st.is_class &&
								!st.is_generic,
						)
					: undefined;
			if (join_val_struct) {
				const strdup_string_fields =
					!owns_strings_uniformly(join_val_struct) &&
					!join_val_struct.functions.some((f) => f.name === "#destroy") &&
					struct_needs_auto_destroy(join_val_struct, status);
				status.code += `struct ${join_val_struct.name} _return_val;\n`;
				status.return_assign = "_return_val";
				build_node(node.value, status);
				status.return_assign = old_return_assign;
				emit_nursery_joins_on_return_c(status);
				reclaim_all_c_scopes(status);
				status.code += `struct ${join_val_struct.name} *_ret_box = (struct ${join_val_struct.name} *)malloc(sizeof(struct ${join_val_struct.name}));\n`;
				status.code += `*_ret_box = _return_val;\n`;
				if (strdup_string_fields) {
					for (const f of direct_string_fields(join_val_struct)) {
						status.code += `_ret_box->${f.name} = nomen_str_dup(_ret_box->${f.name});\n`;
					}
				}
				status.code += `return (struct ${ret_type.name} *)_ret_box;\n`;
				return;
			}
			status.code += `${type_prefix} _return_val;\n`;
			status.return_assign = "_return_val";
			// Mixed string-join normalization: when ANY branch produces a
			// fresh owned heap string (interpolation/concat/call), strdup the
			// non-owned branch values (literals/borrows) at their assignment so
			// `_return_val` uniformly owns its result — returning it directly.
			// When NO branch is owned, keep the join-point `return strdup(...)`
			// normalization (a literal/borrow result must become an owned heap
			// copy for the caller, which frees every string call result).
			const string_join = ret_type.name === "string" && !ret_type.is_view && !ret_type.is_array;
			const branch_values = collect_expression_branch_values(node.value);
			const any_branch_owned =
				string_join &&
				(branch_values.some((v) => is_owned_string_branch_value(v, status)) ||
					// A match whose arms alias its scrutinee temp's payload
					// normalizes them at the arm (before the match-end reclaim)
					// — the join result is owned as-is.
					match_arms_alias_payload_yields(node.value));
			const old_join_owned = status.join_needs_owned_string;
			if (any_branch_owned) status.join_needs_owned_string = true;
			build_node(node.value, status);
			status.join_needs_owned_string = old_join_owned;
			status.return_assign = old_return_assign;
			emit_nursery_joins_on_return_c(status);
			reclaim_all_c_scopes(status);
			if (string_join) {
				status.code += any_branch_owned
					? `return _return_val;\n`
					: `return nomen_str_dup(_return_val);\n`;
			} else {
				status.code += `return _return_val;\n`;
			}
			return;
		}
		// Return-side NRVO: the binding constructed directly in
		// `_return_val` (DeclarationNode.nrvo_sret) — the return declares
		// nothing and copies nothing, but the builder's scope-exit cleanup
		// (the enclosing hoisted temporaries' frees) still runs below.
		const nrvo_elided = !!(node as ReturnNode).nrvo_elided;
		if (!nrvo_elided) {
			status.code += `${type_prefix} _return_val = `;
		}
		// `return self` from a value method: build_value_node dereferences
		// the `self` pointer uniformly (so `var T c = self` and `return self`
		// both copy the struct), so no special-case `*` is needed here.
		const returns_bare_self = false;
		// A trait-typed return inside a monomorphized container method (e.g.
		// `T List_T_at(...) { return self.items.load_int(i); }`) wraps a raw
		// `long`-returning storage primitive (HandleBuffer.load_int/move_int).
		// The declared return type is `struct <Trait> *`, so cast the int
		// expression to the pointer type. Without this, `struct Speaker *_x =
		// long_expr` is an integer-to-pointer conversion error. Skip when the
		// return type is `view T` — that's the universal nomen_view struct,
		// not a pointer.
		if (return_trait && !ret_type.is_view) {
			status.code += `(struct ${ret_type.name} *)`;
		}
		// A string returned via field access (e.g. `return self.name` or
		// `return a.field`) is a BORROW — the storage belongs to the struct.
		// The C backend's auto_free assumes string returns transfer ownership
		// (the caller frees the result), so strdup the borrow here and bump
		// the audit counter. Without this, the caller's auto_free crashes
		// trying to free a non-heap pointer (e.g. a string literal field).
		// This also covers trait method bodies (`return self.field` inside a
		// trait method), which compile to vtable dispatches that ultimately
		// return borrowed struct fields.
		// Only a FIELD access (`return self.name`) borrows the struct's storage
		// and must be strdup'd. A METHOD call that returns a string (e.g.
		// `return sb.to_string()`, or any owned_return/heap-returning method)
		// already produces a fresh owned heap string — strdup'ing it copies the
		// result and LEAKS the original. Detect the access kind and skip the
		// strdup for owned-string-returning method calls.
		let returns_borrowed_string =
			ret_type.name === "string" &&
			!ret_type.is_view &&
			!ret_type.is_pointer &&
			!ret_type.is_array &&
			node.value.node_type === "access";
		// A bare string literal return (`return "Wizard"`) is not heap-allocated;
		// the caller's auto_free would crash freeing it. strdup to make it owned.
		const returns_string_literal =
			ret_type.name === "string" &&
			!ret_type.is_view &&
			!ret_type.is_pointer &&
			!ret_type.is_array &&
			node.value.node_type === "value" &&
			(node.value as ValueNode).value.length >= 2 &&
			(node.value as ValueNode).value.startsWith('"') &&
			(node.value as ValueNode).value.endsWith('"');
		// A bare VARIABLE return (`return s`) hands the caller a pointer the
		// callee does not own when the variable is a parameter or a
		// borrow-initialized local (e.g. `const string t = xs.at(0); return t`,
		// or `const string x = "lit"; return x`). The caller's auto_free frees
		// every string call result (see build_auto_free), so a raw borrow
		// crashes (freeing argv/container storage or a static literal). strdup
		// at the return so the caller frees a fresh heap copy. An OWNED local
		// (a heap value the callee would otherwise free at scope exit) is left
		// alone: ownership transfers to the caller when the decl is spliced out
		// of scoped_declarations below, so strdup'ing it would leak the
		// original. A var is a borrow here iff it is NOT a freeable owned
		// local — i.e. it's a parameter (not in scoped_declarations) or it
		// matches the auto_free borrow test (`is_string_borrow(init)` or a
		// recorded `string_borrow_vars` literal).
		let returns_borrow_var = false;
		if (
			ret_type.name === "string" &&
			!ret_type.is_view &&
			!ret_type.is_pointer &&
			!ret_type.is_array &&
			node.value.node_type === "value" &&
			!returns_string_literal
		) {
			const var_name = (node.value as ValueNode).value;
			// Use the decl captured before the scoped_declarations splice (the
			// returned value is removed there so it isn't freed at scope exit).
			if ((node.value as ValueNode).is_case_move) {
				// `case .ok(v) { return v }` over an owned scrutinee temp: the
				// payload transfers out (the match skips its reclaim), so the
				// binding is returned as-is.
			} else if (!returned_value_decl) {
				// Not a local declaration → a parameter (or otherwise non-local).
				returns_borrow_var = true;
			} else if (
				is_string_borrow(returned_value_decl.value) ||
				!!status.string_borrow_vars?.has(var_name)
			) {
				returns_borrow_var = true;
			} else if (
				returned_value_decl.value &&
				(returned_value_decl.value.node_type === "if" ||
					returned_value_decl.value.node_type === "match" ||
					returned_value_decl.value.node_type === "switch") &&
				!status.string_join_owned_vars?.has(var_name) &&
				!collect_expression_branch_values(returned_value_decl.value).some((v) =>
					is_owned_string_branch_value(v, status),
				)
			) {
				// A join whose every branch yields a non-owned value (`const
				// label = if n == 0 -> "zero" else -> "x"`) was not normalized
				// to an owned string, so it holds a literal or borrow.
				returns_borrow_var = true;
			}
		}
		// A `view string` value returned into an owned `string` return
		// materializes with a LENGTH-BOUNDED copy (malloc len+1 / memcpy /
		// NUL): a thin nomen_str_dup would over-read past the view's end
		// (and mismatches the nomen_view argument type entirely). Restricted
		// to value/access shapes, mirroring the aarch64 return path.
		const returns_view_value =
			ret_type.name === "string" &&
			!ret_type.is_view &&
			!ret_type.is_array &&
			is_view_value(node.value, status) &&
			(node.value.node_type === "value" || node.value.node_type === "access");
		if (returns_borrowed_string) {
			const access = (node.value as AccessNode).access;
			if (access.node_type === "access_func") {
				const fn = access as unknown as {
					name?: string;
					mangled_name?: string;
					owned_return?: boolean;
				};
				const nm = fn.mangled_name || fn.name || "";
				const recv_type = type_from_value_node((node.value as AccessNode).target);
				const recv_name = recv_type?.name;
				// A trait-dispatched method call (`s.speak()` on a trait-typed
				// receiver) routes through the vtable to a conforming method,
				// which on this backend already strdup's its string return. So
				// the dispatched result is a fresh owned heap string — strdup'ing
				// it again leaks the inner copy. Treat it as owned (don't strdup).
				const recv_is_trait = !!recv_name && !!status.traits.find((t) => t.name === recv_name);
				// A concrete method call (`d.speak()`) is owned iff the resolved
				// method strdup's its return — on this backend that is any method
				// with a body whose return type is `string` (every string return
				// is strdup'd). Resolve via the AST (receiver type → struct →
				// method) rather than the heap_returning_functions set, which is
				// not yet populated for methods of structs nested inside a
				// function body (e.g. `main`) at the point this return is built.
				// `to_string` is handled by the dedicated clause below (and
				// `string_to_string` is the identity exception that stays a borrow).
				let concrete_method_owned = false;
				if (recv_name && !recv_is_trait && fn.name && fn.name !== "to_string") {
					// An array receiver's methods live on its `Array_<T>` mono.
					let struct_name = recv_type?.is_array ? `Array_${recv_name}` : recv_name;
					if (recv_type?.type_args?.length) {
						const mono = mono_type_name(recv_type);
						if (status.structs.find((s) => s.name === mono)) struct_name = mono;
					}
					const struct = status.structs.find((s) => s.name === struct_name);
					const m = (struct?.functions ?? []).find((f) => f.name === fn.name);
					if (m && (m as any).has_body && (m as any).return_type?.name === "string") {
						concrete_method_owned = true;
					}
				}
				const returns_owned_string =
					fn.owned_return ||
					(fn.name === "to_string" && nm !== "string_to_string") ||
					nm.startsWith("_string_interpolate_") ||
					recv_is_trait ||
					concrete_method_owned ||
					!!status.heap_returning_functions?.has(nm);
				if (returns_owned_string) returns_borrowed_string = false;
				// A `move_T` call (`owned_return`, e.g. inside `List<string>.pop`'s
				// `return self.items.move_T(idx)`) relinquishes the buffer slot and
				// returns its `char*`. A `Buffer<string>` slot owns an independent
				// heap copy (store_T strdup's), so the returned pointer is already
				// heap — it is handed to the caller as-is (owned_return), no
				// strdup. (When the buffer held shallow borrows, the slot could be
				// rodata and a return-site strdup was required; mv slots make
				// that redundant and a leak.)
				// A container/buffer BORROW accessor (`.at`/`.first`/`.slice` or the
				// backing `load_T`) returns a view into the receiver's storage. This
				// is decisive — it overrides the `concrete_method_owned` conclusion
				// above (which can't tell that `List.at`'s `return self.items.load_T(i)`
				// yields a borrow, not an owned string). When returned from a USER
				// function (receiver is NOT self), the caller frees every string call
				// result, so the borrow must be strdup'd into an owned heap copy;
				// passing the raw borrow through crashes on the caller's free. When
				// the receiver IS self — the accessor method's own body — keep it a
				// borrow: the caller invokes it through `.at`/`.first`, whose result
				// `is_string_borrow` treats as non-owned (not freed), so strdup'ing
				// would hand the caller a heap copy it never frees (a leak). `mv out
				// T` accessors (`owned_return`, e.g. `pop`) relinquish the slot and
				// stay owned.
				const is_container_borrow_accessor =
					!fn.owned_return &&
					(fn.name === "at" || fn.name === "first" || fn.name === "slice" || fn.name === "load");
				if (is_container_borrow_accessor) {
					// Only keep the borrow (skip strdup) when building the accessor
					// method's OWN body — the caller invokes `.at`/`.first`, which
					// `is_string_borrow` treats as non-owned (not freed). A different
					// function (e.g. `Map.get`) returning `self.values.load_T(idx)`
					// must strdup: its caller (`.get`) is not a recognized borrow
					// accessor and frees every string call result. The original
					// `access_receiver_is_self` heuristic was too broad — it matched
					// any `self.<field>.load_T(i)` even inside a non-accessor body.
					const fn_name = status.current_function_name;
					returns_borrowed_string = fn_name !== "at" && fn_name !== "first";
				}
			}
		}
		// The string ZERO value (`return 0` / `return null` for a `out TV`
		// where TV instantiated to string — e.g. Map.get's empty-map path):
		// the fat zero is {NULL, 0}, not nomen_str_dup(0L) (which wouldn't
		// compile) — and there is nothing to deep-copy.
		const returns_string_zero =
			ret_type.name === "string" &&
			!ret_type.is_view &&
			!ret_type.is_array &&
			node.value.node_type === "value" &&
			((node.value as ValueNode).value === "0" || (node.value as ValueNode).value === "null");
		// A STRUCT zero value (`return 0` with the out type instantiated to a
		// value struct — Map.get's missing-key path with TV = struct): emit a
		// zero-initialized compound literal. `(struct X)0` does not compile,
		// and a zeroed struct is the intended zero value (NULL string
		// pointers, 0 scalars).
		const returns_struct_zero =
			is_struct &&
			!return_is_class &&
			!ret_type.is_view &&
			!ret_type.is_array &&
			node.value.node_type === "value" &&
			((node.value as ValueNode).value === "0" || (node.value as ValueNode).value === "null");
		// A zero value of an enum with payloads (a generic `return 0` for
		// `T` = a data enum, e.g. `Set<Shape>.get`) is its zeroed blob.
		const returns_enum_zero =
			!is_struct &&
			!ret_type.is_array &&
			!ret_type.is_nullable &&
			!!status.enums.find((e) => e.name === ret_type.name && e.has_associated_data) &&
			node.value.node_type === "value" &&
			(node.value as ValueNode).value === "0";
		if (
			!returns_string_zero &&
			!returns_view_value &&
			(returns_borrowed_string || returns_string_literal || returns_borrow_var)
		) {
			status.code += `nomen_str_dup(`;
		}
		// A `view string` return of a NON-view expression (an owned string,
		// a field read, a literal) must become the (ptr, len) pair: wrap it
		// in a statement-expression that borrows the fat value's halves. A
		// view-typed value (a slice result, a view variable/param) is
		// already a nomen_view and passes through unchanged.
		const wrap_view_string_return =
			!!ret_type.is_view && ret_type.name === "string" && !is_view_value(node.value, status);
		// Type erasure: when the function returns a class/struct pointer but
		// the return expression is a simple type (e.g. long from HandleBuffer's
		// type-erased load_int/move_int), cast the expression to the correct
		// pointer type so C's type system is satisfied.
		const expr_type_name = node.type?.name || "";
		const expr_is_simple = !status.structs.find(
			(s) => s.name === expr_type_name && !s.is_simple_type,
		);
		const needs_type_erasure_cast =
			is_struct &&
			expr_is_simple &&
			!returns_bare_self &&
			!returns_borrowed_string &&
			!ret_type.is_view &&
			!ret_type.is_array;
		if (needs_type_erasure_cast) {
			status.code += return_is_class ? `(struct ${mono_ret_name}*)` : `(struct ${mono_ret_name})`;
		}
		if (wrap_view_string_return) {
			status.code += `({ nomen_string _p = `;
		}
		if (returns_string_zero) {
			status.code += `(nomen_string){0,0}`;
		} else if (returns_struct_zero) {
			status.code += `(struct ${mono_ret_name}){0}`;
		} else if (returns_enum_zero) {
			status.code += `(${c_typedef_name(ret_type.name!)}){0}`;
		} else if (returns_view_value) {
			c_materialize_view_string(node.value, status);
		} else if (!nrvo_elided) {
			// Return-side NRVO: the binding already constructed in
			// `_return_val` (the NRVO declaration branch) — no value build, no
			// re-declaration; the scope-exit cleanup below still runs.
			emit_return_value(node.value, nir_value, status);
		}
		if (wrap_view_string_return) {
			status.code += `; nomen_view _v = { (void*)_p.ptr, _p.len }; _v; })`;
		}
		if (
			!returns_string_zero &&
			!returns_struct_zero &&
			!returns_view_value &&
			(returns_borrowed_string || returns_string_literal || returns_borrow_var)
		) {
			status.code += `)`;
		}
		status.code += `;\n`;
		// An enum-with-data returned from a FIELD read (`return self.m`)
		// bitwise-copies the blob — sharing the field's payload pointers with
		// the struct, whose destroy still owns and frees them. Take a mv
		// copy into `_return_val` (the source is left untouched), so the
		// caller's value is independent of the source's lifetime. Only
		// FIELD-read returns need the boundary copy: a pure call result
		// already owns its payloads, and a variable return TRANSFERS them (the
		// returned decl is spliced from the cleanup).
		const ret_src_is_field_read =
			node.value.node_type === "access" &&
			(node.value as AccessNode).access?.node_type === "access_field";
		const return_enum =
			ret_src_is_field_read &&
			!returns_string_zero &&
			!returns_struct_zero &&
			!returns_view_value &&
			ret_type.name !== "string" &&
			!ret_type.is_view &&
			!ret_type.is_array &&
			status.enums.find((e) => e.name === ret_type.name && e.has_associated_data);
		if (return_enum) {
			status.code += `_return_val = ${ret_type.name}_copy(_return_val);\n`;
		}
		// `return T(...) + [ ... ]`: apply the named-field overrides to the
		// _return_val temp before returning it. A FORWARDED normalizing base
		// (`[ .. make(), f = v ]`) owns DEEP COPIES in its string fields — an
		// override store would displace the copy un-freed — so reclaim each
		// overridden string field's displaced value BEFORE the raw store.
		const forwarded_override_base =
			node.value?.node_type === "func_call" &&
			(node.value as FunctionCallNode).field_overrides?.length
				? node.value
				: node.value?.node_type === "anon_struct" && (node.value as AnonStructNode).base
					? (node.value as AnonStructNode).base
					: undefined;
		if (
			is_struct &&
			!return_is_class &&
			return_struct &&
			forwarded_override_base?.node_type === "func_call" &&
			(node.value as FunctionCallNode).name !== return_struct.name &&
			is_normalized_struct_call(forwarded_override_base, status)
		) {
			const overrides =
				node.value.node_type === "func_call"
					? (node.value as FunctionCallNode).field_overrides
					: (node.value as unknown as { fields: { name: string; value: BaseNode }[] }).fields;
			for (const field of direct_string_fields(return_struct)) {
				if (!overrides?.some((o) => o.name === field.name)) continue;
				status.code += `free(_return_val.${field.name}.ptr);\n`;
			}
		}
		// An OVERRIDE-CONSTRUCTOR base (`[ .. R(x), f = v ]`) seeded each
		// overridden field with the field's DEFAULT expression — a
		// non-literal default (e.g. `var string a = "de" + "fault"`) was
		// evaluated fresh at construction and is owned by the struct alone,
		// so the raw override store below would orphan it. A custom `#init`'s
		// computed seed owns heap the same way. Reclaim it first.
		if (
			is_struct &&
			!return_is_class &&
			return_struct &&
			node.value?.node_type === "func_call" &&
			(node.value as FunctionCallNode).name === return_struct.name
		) {
			for (const name of override_displaced_string_fields(
				return_struct,
				(node.value as FunctionCallNode).field_overrides,
				(expr) => is_owned_heap_temp(expr, status),
			)) {
				status.code += `free(_return_val.${name}.ptr);\n`;
			}
		}
		if (has_field_overrides(node.value)) {
			emit_field_overrides("_return_val", node.value, build_node, status, "", ";\n");
		}
		// Return-boundary normalization for value structs with string fields,
		// for the TRANSFER shape only: `return <bare local/parameter>`. The
		// returned variable dies at the return, so the boundary makes the
		// value uniformly heap-owned — recorded (heap) fields transfer raw
		// (their records were dropped above), unrecorded fields (rodata or
		// borrows) are strdup'd — and the caller records every string field
		// of a binding of a REGISTERED normalizing function and frees them at
		// scope exit (see record_call_init_string_fields). Every other shape
		// keeps the status quo: forwarded registered calls already carry
		// uniformly-owned values (skipping avoids leaking the inner
		// buffers), and container borrow accessors keep their slot-owned
		// borrow semantics (normalizing them would leak in expression-temp
		// consumers). The set of normalizing functions comes from the
		// whole-program pre-pass (struct_return_classification.ts).
		const bare_local_return =
			node.value.node_type === "value" &&
			(node.value as ValueNode).value !== "0" &&
			(node.value as ValueNode).value !== "null" &&
			// A LOCAL only: `return <param>` aliases the caller's argument
			// (params pass by address), so normalizing it would hand the
			// caller fresh copies nobody frees. The spliced declaration is
			// the ownership-transfer proof.
			!!returned_value_decl;
		if (
			is_struct &&
			!return_is_class &&
			!ret_type.is_view &&
			!ret_type.is_array &&
			return_struct &&
			!returns_struct_zero &&
			bare_local_return &&
			// STRUCT_PLAN_3 B1 cutover: an OWNING struct's string fields are
			// uniformly heap (the ctor strdup'd the seed, stores strdup
			// non-heap RHS, load_T strdups slot copies) — the bare local's
			// bytes transfer raw and the caller's destroy frees them; a
			// strdup here would orphan the donor's heap copy.
			!owns_strings_uniformly(return_struct)
		) {
			for (const field of direct_string_fields(return_struct)) {
				if (returned_recorded_string_fields?.has(field.name)) continue;
				status.code += `_return_val.${field.name} = nomen_str_dup(_return_val.${field.name});\n`;
			}
		}
		// Struct-CONSTRUCTOR RETURN normalization (`return R(a, b)`, and the
		// override-constructor form `return [ .. R(a), f = v ]`): the
		// constructor stored its string arguments raw (borrows), so the return
		// boundary strdup's every string field the caller would otherwise free
		// as rodata / dangle after the callee's scope-exit reclaims the
		// argument. Arguments that already own heap transfer raw. For the
		// override form the overrides were applied to `_return_val` above
		// (raw pair stores), so an overridden field holds the OVERRIDE value's
		// pair and follows ITS ownership (a heap local the callee's exit would
		// otherwise reclaim — the dangling shape — is copied).
		if (
			is_struct &&
			!return_is_class &&
			!ret_type.is_view &&
			!ret_type.is_array &&
			return_struct &&
			!returns_struct_zero &&
			node.value?.node_type === "func_call" &&
			(node.value as FunctionCallNode).name === return_struct.name &&
			!return_struct.name.startsWith("_")
		) {
			const call = node.value as FunctionCallNode;
			// STRUCT_PLAN_3 B1 cutover: an OWNING struct's ctor strdup'd every
			// string seed (param, default, and computed alike), so every
			// NON-overridden field is uniformly heap and transfers raw — only
			// the overridden fields follow the override value's ownership.
			const mv = owns_strings_uniformly(return_struct);
			const skip = call.field_overrides?.length
				? override_return_string_fields(return_struct, call.field_overrides, status, {
						base_skip: ctor_return_owned_string_fields(return_struct, call, status),
						base_uniformly_owned: mv || undefined,
					})
				: mv
					? new Set(direct_string_fields(return_struct).map((f) => f.name))
					: ctor_return_owned_string_fields(return_struct, call, status);
			for (const field of direct_string_fields(return_struct)) {
				if (skip.has(field.name)) continue;
				status.code += `_return_val.${field.name} = nomen_str_dup(_return_val.${field.name});\n`;
			}
		}
		// FORWARDED normalizing base with overrides, in both checked shapes:
		// `return [ .. make(), f = v ]` as a rewritten func_call with
		// `field_overrides`, or as a base-bearing anonymous struct literal.
		// The base's string fields arrived uniformly heap-owned (transfer
		// raw); an overridden field holds the override value's pair and is
		// strdup'd unless that value owns heap (its displaced copy was
		// reclaimed before the override store above).
		if (
			is_struct &&
			!return_is_class &&
			!ret_type.is_view &&
			!ret_type.is_array &&
			return_struct &&
			!returns_struct_zero &&
			forwarded_override_base?.node_type === "func_call" &&
			(node.value as FunctionCallNode).name !== return_struct.name &&
			is_normalized_struct_call(forwarded_override_base, status)
		) {
			const overrides =
				node.value.node_type === "func_call"
					? (node.value as FunctionCallNode).field_overrides
					: (node.value as unknown as { fields: { name: string; value: BaseNode }[] }).fields;
			const skip = override_return_string_fields(return_struct, overrides, status, {
				base_uniformly_owned: true,
			});
			for (const field of direct_string_fields(return_struct)) {
				if (skip.has(field.name)) continue;
				status.code += `_return_val.${field.name} = nomen_str_dup(_return_val.${field.name});\n`;
			}
		}
		// Tuple-literal RETURN normalization: `return [a, b]` (the literal is
		// now a `_Tuple_` constructor call) hands the caller a tuple whose
		// STRING fields must be uniformly heap-owned, so the caller's
		// destructured bindings can take ownership (and free at scope exit)
		// without a per-element heap check across the call. Elements that
		// already own heap (a transferred heap local, a fresh non-borrow
		// expression) stay raw; everything else — string literals,
		// non-transferred locals, parameters, borrow accessors — is strdup'd
		// in place on the return temp.
		if (
			is_struct &&
			!return_is_class &&
			!ret_type.is_view &&
			!ret_type.is_array &&
			return_struct &&
			!returns_struct_zero &&
			node.value?.node_type === "func_call" &&
			String((node.value as FunctionCallNode).name ?? "").startsWith("_Tuple_") &&
			!!(node.value as FunctionCallNode).type?.name?.startsWith("_Tuple_")
		) {
			const tuple_call = node.value as FunctionCallNode;
			for (const field of direct_string_fields(return_struct)) {
				const idx = parseInt(field.name.replace(/^_/, ""), 10);
				const element = tuple_call.params[idx];
				if (element && tuple_return_owned_element(element, status.heap_strings)) continue;
				status.code += `_return_val.${field.name} = nomen_str_dup(_return_val.${field.name});\n`;
			}
		}
		if (moved_string_flag) {
			status.code += `${moved_string_flag} = 1;\n`;
		}
		emit_nursery_joins_on_return_c(status);
		reclaim_all_c_scopes(status);
		status.code += `return _return_val;\n`;
	}
}

/**
 * Find a declaration by name across the current scope frame and all enclosing
 * frames on the c_scope_stack. A return inside an if/while sub-scope may
 * reference a variable declared in an enclosing scope, which is not in the
 * current `scoped_declarations` (a fresh frame per enter_c_scope).
 */
function find_decl_across_scopes(name: string, status: BuildStatus): DeclarationNode | undefined {
	let decl = status.scoped_declarations.find((d) => d.name === name);
	if (decl) return decl;
	const stack = status.c_scope_stack;
	if (stack) {
		for (let i = stack.length - 1; i >= 0; i--) {
			decl = stack[i].find((d) => d.name === name);
			if (decl) return decl;
		}
	}
	return undefined;
}

/**
 * C expression for the companion `_has` flag of a returned nullable value
 * (struct or scalar), or undefined when the returned value isn't nullable.
 * A bare variable/param's flag is the sibling `<name>_has` (emitted by the
 * declaration path / the two-C-parameter ABI); a field access appends `_has`
 * to the built lvalue.
 */
/**
 * A call (free function or method) whose result is a flagged nullable: its
 * null-ness travels through the callee's hidden `_ret_has` out-param, not a
 * `_has` companion — `<call>_has` is not an expression.
 */
function is_nullable_call_value(value: BaseNode | undefined | null, status: BuildStatus): boolean {
	if (!value) return false;
	const is_call =
		value.node_type === "func_call" ||
		(value.node_type === "access" && (value as AccessNode).access.node_type === "access_func");
	if (!is_call) return false;
	const t = type_from_value_node(value);
	return (
		!!t?.is_nullable && (is_nullable_struct_type(t, status) || is_nullable_scalar_type(t, status))
	);
}

function nullable_flag_expr_of_value(
	value: BaseNode | undefined | null,
	status: BuildStatus,
): string | undefined {
	if (!value) return undefined;
	const t = type_from_value_node(value);
	if (!t?.is_nullable) return undefined;
	const flagged = is_nullable_struct_type(t, status) || is_nullable_scalar_type(t, status);
	if (!flagged) return undefined;
	if (value.node_type === "value") {
		return has_flag_name((value as ValueNode).value);
	}
	if (value.node_type === "access") {
		const saved = begin_code_scratch(status);
		build_node(value, status);
		const expr = end_code_scratch(status, saved);
		return `${expr}_has`;
	}
	return undefined;
}
