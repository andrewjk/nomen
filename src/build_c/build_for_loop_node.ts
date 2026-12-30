import { mono_type_name } from "../build_common/mono_name.ts";
import { structs_named } from "../build_common/structs_named.ts";
import type { NirStmt } from "../nir/nir.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import ForLoopNode from "../nodes/ForLoopNode.ts";
import RangeNode from "../nodes/RangeNode.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import build_auto_free from "./build_auto_free.ts";
import build_node from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { build_block_with_cursor } from "./emit_nir.ts";
import c_function_name from "./utils/c_function_name.ts";
import {
	enter_c_scope,
	leave_c_scope,
	pop_c_loop_frame,
	push_c_loop_frame,
} from "./utils/c_scope.ts";
import c_type from "./utils/c_type.ts";
import emit_allocations from "./utils/emit_allocations.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";

export default function build_for_loop_node(
	node: ForLoopNode,
	status: BuildStatus,
	nir?: NirStmt & { kind: "for" },
) {
	if (node.list?.node_type === "range") {
		// Temporaries the bounds need (`0..size(a + b)`) are built and freed by
		// the enclosing scope: the loop's own frame is freed on every pass.
		const range = node.list as RangeNode;
		emit_allocations(range.left_value, status);
		emit_allocations(range.right_value, status);
	}
	const old_scoped_declarations = status.scoped_declarations;
	status.scoped_declarations = enter_c_scope(status);
	const old_deferred_frees = status.deferred_frees;
	status.deferred_frees = [];
	push_c_loop_frame(status);

	// The `for ref` borrow registrations this loop made for its body build —
	// restored at exit so a later build never sees a stale entry. Nested
	// same-name loops must not drop an enclosing loop's registration, so each
	// flag records whether the name was ALREADY registered before this loop.
	let registered_ref_item: string | undefined;
	let registered_ref_param_nested = false;
	let registered_borrow_item_nested = false;

	if (node.item && node.list) {
		if (node.list.node_type == "range") {
			// Wrap in a block so the loop variable is scoped to this loop,
			// preventing redefinition when multiple for-loops use the same
			// variable name in the same scope.
			// The bound is read once, after the start and before the first
			// pass (every backend agrees): a body that changes what the bound
			// reads (`0..xs.length` with a push) doesn't change the count.
			const range = node.list as RangeNode;
			status.code += "{\n";
			status.code += `${c_type("int")} `;
			build_node(node.item, status);
			status.code += " = ";
			if (range.left_value) {
				build_node(range.left_value, status);
			}
			status.code += ";\n";
			const end_var = `_end_${node.item.value}`;
			status.code += `${c_type("int")} ${end_var} = `;
			if (range.right_value) {
				build_node(range.right_value, status);
			}
			status.code += ";\nfor (; ";
			build_node(node.item, status);
			status.code += ` < ${end_var}; `;
			build_node(node.item, status);
			status.code += "++)\n{\n";
		} else if (status.traits.find((t) => t.name === node.item.type.name) !== undefined) {
			// A trait array's elements are boxed handles. The item holds the
			// handle itself, so it dispatches like a class pointer (register it
			// in class_vars — `&item` would be the address of the local). The
			// index is named after the item: a bare `i` shadowed a user `i`.
			const length = type_from_value_node(node.list).length;
			const idx_var = `_idx_${node.item.value}`;
			const pack_name =
				node.list.node_type === "value" ? (node.list as ValueNode).value : undefined;
			status.code += `for (long long ${idx_var} = 0; ${idx_var} < `;
			if (pack_name && status.function_variadic_params?.has(pack_name)) {
				// A variadic pack's count rides its hidden `_<name>_len`.
				status.code += `_${pack_name}_len`;
			} else {
				build_node(length!, status);
			}
			status.code += `; ${idx_var}++)\n{\n`;
			status.code += `void *${c_function_name(node.item.value)} = *(`;
			// A trait-array parameter is already the `void **` element pointer.
			status.suppress_dereference = node.list.node_type === "value";
			build_node(node.list!, status);
			status.suppress_dereference = false;
			status.code += ` + ${idx_var});\n`;
			if (!status.class_vars) status.class_vars = new Set();
			status.class_vars.add(node.item.value);
		} else {
			const list_type = type_from_value_node(node.list);
			// A generic element (`...Box<int>`) is its specialized struct.
			const element_type = (list_type.name && mono_type_name(list_type)) || "int";
			const idx_var = `_idx_${node.item.value}`;
			// Heap-allocated arrays (e.g. from Array.with with a runtime count)
			// have no compile-time length — read it from the Array_<T> header's
			// `length` field, and index into the data region past the header.
			const list_name = node.list!.node_type === "value" ? (node.list as any).value : undefined;
			let is_heap = !!list_name && !!status.heap_array_vars?.has(list_name);
			// A call-returned array (`for v of triple()`) has no compile-time
			// length: the `build_node(list_type.length!)` header read used to
			// crash the build. Materialize the call ONCE into a heap temp —
			// re-evaluating the expression in the loop header would otherwise
			// re-invoke the call on every condition check and element load —
			// register it in heap_array_vars, and iterate the temp via the
			// existing heap path. The temp's declaration joins the ENCLOSING
			// scope frame so break/continue (which reclaim the loop frame)
			// never free it out from under the loop condition, while the
			// normal scope-exit and return paths do.
			const list_is_call =
				node.list.node_type === "func_call" ||
				(node.list.node_type === "access" &&
					(node.list as any).access?.node_type === "access_func");
			let temp_list: string | undefined;
			if (!is_heap && !list_type.length && list_is_call) {
				const id = (status.label_counter = (status.label_counter ?? 0) + 1);
				temp_list = `_list_${id}`;
				status.code += `struct Array_${element_type}* ${temp_list} = `;
				build_node(node.list!, status);
				status.code += `;\n`;
				if (!status.heap_array_vars) status.heap_array_vars = new Set();
				status.heap_array_vars.add(temp_list);
				const decl = new DeclarationNode(
					node.list.start,
					"private",
					"const",
					temp_list,
					list_type,
					node.list,
				);
				const stack = status.c_scope_stack;
				if (stack && stack.length >= 2) {
					stack[stack.length - 2].push(decl);
				} else {
					old_scoped_declarations.push(decl);
				}
				is_heap = true;
			}
			// The temp's C text is already emitted; re-building the list node
			// would re-invoke the call.
			const emit_list_ref = () => {
				if (temp_list) {
					status.code += temp_list;
				} else {
					build_node(node.list!, status);
				}
			};
			status.code += `for (int ${idx_var} = 0; ${idx_var} < `;
			if (is_heap) {
				emit_list_ref();
				status.code += `->length`;
			} else if (list_type.length) {
				build_node(list_type.length, status);
			} else if (list_name && status.function_variadic_params?.has(list_name)) {
				// A variadic parameter's count rides its hidden `_<name>_len`
				// (it varies per call, so no compile-time stamp exists).
				status.code += `_${list_name}_len`;
			} else {
				// A raw `T[]` param takes its length from its callers' stamps
				// (check_function_call). With none, every caller passes a
				// heap array (its data pointer, the header just before it) —
				// or nobody calls the function and its loop never runs.
				if (status.structs.some((s) => s.name === `Array_${element_type}`)) {
					status.code += `((struct Array_${element_type}*)((char*)(`;
					emit_list_ref();
					status.code += `) - sizeof(struct Array_${element_type})))->length`;
				} else {
					status.code += "0";
				}
			}
			status.code += `; ${idx_var}++)\n{\n`;
			// Class-typed elements are pointers — emit `struct T *item`
			// instead of `T item` (which would be a by-value struct).
			const elem_struct = structs_named(status.structs, element_type).find(
				(s) => !s.is_simple_type,
			);
			const elem_is_class = !!elem_struct?.is_class;
			// A class (`Box<T>`) element is already a handle: a `ref` item is
			// the slot's pointer itself, so field writes land in the pointee.
			const ref_slot = node.item_is_ref && !elem_is_class;
			if (ref_slot) {
				// TRUE ELEMENT BORROW (the `ref`-param shape): the item is a
				// POINTER to its array slot — reads and writes go through it,
				// so a store lands in the array immediately (visible to
				// `arr[i]` reads and any alias in the same body). No
				// end-of-iteration write-back exists: arrays are
				// fixed-length, so the slot address is stable for the loop's
				// lifetime and the borrow needs no invalidation. Body
				// accesses deref through `function_ref_params`, exactly like
				// a `ref T` parameter or the `ref T x = list.at(i)` element
				// borrow.
				if (!status.function_ref_params) status.function_ref_params = new Set();
				registered_ref_param_nested = status.function_ref_params.has(node.item.value);
				status.function_ref_params.add(node.item.value);
				if (element_type === "string") {
					if (!status.loop_ref_borrow_items) status.loop_ref_borrow_items = new Set();
					registered_borrow_item_nested = status.loop_ref_borrow_items.has(node.item.value);
					status.loop_ref_borrow_items.add(node.item.value);
					registered_ref_item = node.item.value;
				}
				const elem_c = elem_struct ? `struct ${element_type}` : c_type(element_type);
				const elem_ptr = elem_is_class ? `struct ${element_type} **` : `${elem_c} *`;
				status.code += `${elem_ptr}${c_function_name(node.item.value)} = `;
				if (is_heap) {
					status.code += `((${elem_ptr})((char *)`;
					emit_list_ref();
					status.code += ` + sizeof(struct Array_${element_type}))) + ${idx_var};\n`;
				} else {
					emit_list_ref();
					status.code += ` + ${idx_var};\n`;
				}
			} else if (elem_is_class) {
				status.code += `struct ${element_type} *${c_function_name(node.item.value)} = `;
				if (!status.class_vars) status.class_vars = new Set();
				status.class_vars.add(node.item.value);
			} else if (elem_struct) {
				status.code += `struct ${element_type} ${c_function_name(node.item.value)} = `;
			} else {
				status.code += `${c_type(element_type)} ${c_function_name(node.item.value)} = `;
			}
			if (!ref_slot) {
				if (is_heap) {
					// Data lives just past the Array_<T> header: index into it.
					// Class elements are stored as pointers (struct T **); struct
					// and primitive elements are stored by-value (T *).
					const elem_ptr = elem_is_class
						? `struct ${element_type} **`
						: `${elem_struct ? `struct ${element_type}` : c_type(element_type)} *`;
					status.code += `((${elem_ptr})((char *)`;
					emit_list_ref();
					status.code += ` + sizeof(struct Array_${element_type})))[${idx_var}];\n`;
				} else {
					// A struct-element array parameter is already the element
					// pointer: index it, don't deref it as a struct value.
					const old_suppress = status.suppress_dereference;
					status.suppress_dereference = node.list.node_type === "value";
					emit_list_ref();
					status.suppress_dereference = old_suppress;
					status.code += `[${idx_var}];\n`;
				}
			}
		}
	}

	// Push the ref write-back so break/continue emit it before jumping.
	// (`for ref` loops push `undefined` — the pointer-borrow item writes
	// through its slot pointer directly; nothing is deferred.)
	if (!status.loop_writebacks) status.loop_writebacks = [];
	status.loop_writebacks.push(undefined);

	(status.loop_updates ??= []).push(node.update);
	build_block_with_cursor(node, nir?.body, status);
	status.loop_updates.pop();

	// Emit the update expression at the end of each iteration
	if (node.update) {
		build_node(node.update, status);
		status.code += ";\n";
	}

	build_auto_free(status);

	status.code += `}\n`;

	status.loop_writebacks.pop();

	// Close the wrapping block for range for-loops (scoping the loop
	// variable to prevent redefinition).
	if (node.list && node.list.node_type == "range") {
		status.code += `}\n`;
	}

	pop_c_loop_frame(status);
	leave_c_scope(status);
	status.scoped_declarations = old_scoped_declarations;
	status.deferred_frees = old_deferred_frees;
	// The loop-borrow registrations die with the loop body: a later build
	// must not treat an out-of-scope name as a borrowed array slot. An
	// enclosing loop's registration stays (the nested flags).
	if (!registered_ref_param_nested) {
		status.function_ref_params?.delete(node.item?.value ?? "");
	}
	if (registered_ref_item !== undefined && !registered_borrow_item_nested) {
		status.loop_ref_borrow_items?.delete(registered_ref_item);
	}
}
