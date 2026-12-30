import { c_line_directive, c_line_reset } from "../build_common/debug_info.ts";
import {
	is_trait_field_type,
	owned_fixed_string_array_length,
	struct_needs_auto_destroy,
	struct_needs_destroy,
} from "../build_common/destroy_analysis.ts";
import { owns_strings_uniformly } from "../build_common/has_string_fields.ts";
import { layout_header_size } from "../build_common/layout.ts";
import { mono_struct_name, mono_type_name } from "../build_common/mono_name.ts";
import {
	moved_variadic_elem_struct,
	moved_variadic_elem_trait,
} from "../build_common/moved_variadic.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import {
	is_nullable_enum_with_data,
	has_flag_name,
	is_nullable_struct_type,
} from "../build_common/nullable_struct.ts";
import { classify_param } from "../build_common/param_classify.ts";
import { box_clone_refs } from "../build_common/raw_refs.ts";
import scan_force_heap_strings from "../build_common/scan_force_heap_strings.ts";
import { moved_param_is_consumed } from "../build_common/scan_moved_param_consumed.ts";
import { param_is_string_transfer } from "../build_common/string_transfer.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { emit_c_trace } from "../build_common/trace.ts";
import { trait_slot_names } from "../build_common/trait_slots.ts";
import { array_row_type } from "../check/utils/array_row_types.ts";
import { is_overloaded, mangled_label } from "../check/utils/function_overload.ts";
import type ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import StructNode from "../nodes/StructNode.ts";
import TraitNode from "../nodes/TraitNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import build_array_values_node from "./build_array_values_node.ts";
import build_auto_free, {
	discard_string_field_records,
	DESTROYS_IN_PROGRESS,
	emit_fixed_string_array_free,
	emit_heap_array_field_free,
	emit_struct_destroys,
} from "./build_auto_free.ts";
import { heap_elem_c_type } from "./build_declaration_node.ts";
import build_foreign from "./build_foreign.ts";
import { statements_definitely_return } from "./build_function_node.ts";
import { pointer_element_c_type } from "./build_index_node.ts";
import build_node from "./build_node.ts";
import { is_owned_heap_temp } from "./build_operation_node.ts";
import build_parameter_node from "./build_parameter_node.ts";
import { ensure_weak_runtime } from "./build_spawn_node.ts";
import { ensure_runtime_for_method } from "./build_spawn_node.ts";
import { build_struct_body_to_header } from "./build_struct_body.ts";
import type BuildStatus from "./BuildStatus.ts";
import { emit_method_body_from_nir } from "./emit_nir.ts";
import { ensure_box_clone } from "./utils/box_clone.ts";
import c_function_name, { emit_library_code } from "./utils/c_function_name.ts";
import { enter_c_scope, leave_c_scope } from "./utils/c_scope.ts";
import c_type from "./utils/c_type.ts";
import { begin_code_scratch, end_code_scratch } from "./utils/code_scratch.ts";
import emit_allocations from "./utils/emit_allocations.ts";
import mark_unused_params from "./utils/mark_unused_params.ts";
import mv_owns_flag_decl from "./utils/mv_owns_flag.ts";
import {
	emit_owning_buffer_body,
	emit_owning_buffer_enum_body,
	emit_owning_buffer_string_body,
	emit_trivial_struct_modify_T,
	owning_buffer_element,
	owning_buffer_enum_element,
	owning_buffer_is_string_elem,
} from "./utils/owning_buffer_specialize.ts";
import { begin_ref_string_entries } from "./utils/ref_string_args.ts";
import scan_borrow_only_strings from "./utils/scan_borrow_only_strings.ts";
import { global_moved_flags } from "./utils/struct_global.ts";
import { try_emit_boxed_trait_arg_c } from "./utils/trait_box.ts";
import {
	is_inline_array_field,
	trait_field_c_type,
	trait_field_has_flag,
} from "./utils/trait_field_lvalue.ts";

export default function build_struct_node(node: StructNode, status: BuildStatus) {
	emit_library_code(node.is_library, () => emit_struct_node(node, status));
}

function emit_struct_node(node: StructNode, status: BuildStatus) {
	if (node.is_generic) return;

	// The runtime is the library's dependency (ASYNC.md): if any
	// of this struct's raw bodies reference the concurrency runtime, pull it
	// in — keyed on body content, never on a type name (the old
	// CONCURRENCY_TYPES set is gone).
	for (const func of node.functions) {
		ensure_runtime_for_method(func, status);
	}

	// If it's an inbuilt type, only build its functions
	// That way we can add e.g. traits like Stringable to ints
	if (node.is_simple_type) {
		status.code += `// Struct ${node.name}\n`;
		build_struct_functions(node, status);
		status.code += "\n";
		return;
	}

	// TODO: Only if top-level
	status.headers += `// Struct ${node.name}\n`;
	status.code += `// Struct ${node.name}\n`;

	if (node.traits.length) {
		build_struct_traits(node, status);
	}

	// Struct body (typedef) was already emitted by build_struct_body in the first pass.
	// We just need to emit the forward declaration to headers here.
	status.headers += `struct ${node.name};\n`;

	const custom_inits = node.functions.filter((f) => f.name === "#init" && f.has_body);
	const custom_init = custom_inits[0];

	// Classes are heap-allocated: the constructor returns a pointer and
	// mallocs the instance internally. Structs remain stack-allocated by
	// value. `accessor` picks `.` vs `->` for field writes in the body.
	const is_class = !!node.is_class;
	const accessor = is_class ? "->" : ".";

	// The constructor returns by tag (`struct Foo` / `struct Foo*`): the tag is
	// never mangled (only the typedef is), so the signature stays valid whether
	// or not a GUI build mangles the typedef name. Each `#init` overload emits
	// under its own label: mangled by param types when the struct has several,
	// the plain `<Struct>_init` otherwise.
	const ctor_return = is_class ? `struct ${node.name}*` : `struct ${node.name}`;
	const field_params = node.fields
		.filter((f) => f.value == null)
		.map((f) => {
			let decl = c_param_decl(f.type, f.name, status);
			if (is_nullable_struct_type(f.type, status) || is_nullable_scalar_type(f.type, status)) {
				decl += `, unsigned char ${has_flag_name(c_function_name(f.name))}`;
			}
			return decl;
		})
		.join(", ");
	const ctor_sig = (init: FunctionNode) => {
		const ctor_params = init.params
			.filter((p) => !p.is_self_param)
			.map((p) => {
				// Variadic params are emitted as `long _name_len, T *name`
				// (mirroring build_function_node), so the body can read
				// `name[i]` and `_name_len`.
				let decl = "";
				if (p.is_variadic) {
					decl += `long long _${p.name}_len, `;
				}
				decl += c_param_decl(p.type, p.name, status, {
					is_ref: p.is_ref || p.type.is_ref,
					declaration: p.declaration,
				});
				// A nullable struct value param (`T? f`, T a non-class
				// struct) or nullable scalar param (`int? f`) takes a
				// companion `unsigned char <name>_has` flag as the very next
				// C parameter (mirrors build_function_node). The constructor
				// body reads the flag through the param name directly.
				if (
					!p.is_variadic &&
					(is_nullable_struct_type(p.type, status) || is_nullable_scalar_type(p.type, status))
				) {
					decl += `, unsigned char ${has_flag_name(c_function_name(p.name))}`;
				}
				return decl;
			})
			.join(", ");
		const label = is_overloaded(node, "#init")
			? mangled_label(init, node.name)
			: `${node.name}_init`;
		return `${ctor_return} ${label}(${ctor_params})`;
	};

	if (custom_init) {
		for (const ci of custom_inits) {
			status.headers += `${ctor_sig(ci)};\n`;
		}
	} else {
		status.headers += `${ctor_return} ${node.name}_init(${field_params});\n`;
	}

	if (custom_init) {
		for (const custom_init of custom_inits) {
			// Custom init — generate a constructor function with the user-facing
			// signature (no self param). Inside, create a local `self` struct,
			// run the init body (which assigns fields via `self.field = ...`),
			// then return it.
			status.code += `${ctor_sig(custom_init)}\n{\n`;
			emit_c_trace(status, `${node.name}_init`, `${node.name}.#init`, node.is_library);
			// A constructor is a function of its own: start it with fresh
			// name-keyed ownership maps, as methods do (build_struct_functions).
			// It can be emitted mid-way through another function (a generic
			// mono's `#init`), and that function's `var v` flag answered the
			// init's own `v` — `_mv_owns_v = 1;` with no declaration here.
			const restore_ownership_maps = reset_name_keyed_ownership(status, node.is_library);
			if (is_class) {
				status.code += `struct ${node.name}* self = malloc(sizeof(struct ${node.name}));\n`;
			} else {
				status.code += `struct ${node.name} self;\n`;
			}
			if (layout_header_size(node) > 0) {
				if (node.traits.length) {
					status.code += `self${accessor}_vt = &_${node.name}_traits;\n`;
				} else if (!is_class) {
					// Constructed stamp: a value struct's `_vt` is non-zero for
					// every constructed instance, so a mv Buffer's per-slot
					// destroy can skip zeroed (unconstructed) cap slots — the
					// inline counterpart of HandleBuffer's NULL pointer-slot guard.
					status.code += `self${accessor}_vt = (void *)1;\n`;
				}
			}

			// Track which `self.<field>`s hold a real value while the init body
			// runs. The instance is a fresh `malloc` — fields start as garbage,
			// so the FIRST body write to a field must skip the displaced-value
			// reclaim. Defaulted fields (seeded below) hold a real value before
			// the body, so their first write reclaims the default normally.
			const old_init_assigned_fields = status.init_assigned_fields;
			status.init_assigned_fields = new Set();
			const old_init_default_reclaimed = status.init_default_reclaimed_fields;
			status.init_default_reclaimed_fields = new Set();
			// The init body builds outside build_function_node — isolate its
			// name-keyed records the same way (a store to a body local, or a
			// param's type, must not leak into — or inherit from — a later /
			// earlier function's build).
			const old_init_heap_string_fields = status.heap_string_fields;
			status.heap_string_fields = undefined;
			const old_init_variable_types = status.variable_types;
			status.variable_types = new Map();

			// Apply default field values BEFORE the custom init body runs, so any
			// field the init doesn't explicitly assign still gets its default.
			// A defaulted field holds a REAL value before the body — record it
			// as already-assigned so the body's first write reclaims the
			// default instead of skipping (only truly uninitialized fields
			// start as garbage).
			for (const field of node.fields) {
				if (field.value) {
					status.init_assigned_fields?.add(`self.${field.name}`);
					if (field.type.storage_kind === "stack_array" && field.type.length) {
						emit_fixed_array_field_default(
							`self${accessor}${field.name}`,
							field.value,
							status,
							owned_fixed_string_array_length(node, field.type),
						);
						continue;
					}
					if (
						field.type.is_view &&
						!field.type.is_array &&
						!is_nullable_struct_type(field.type, status)
					) {
						// Defaulted view field (see the auto-init loop): borrow the
						// string literal's storage, or zero the pair.
						if (field.type.name === "string") {
							status.code += `{ nomen_string _p = `;
							build_node(field.value, status);
							status.code += `; self${accessor}${field.name} = (nomen_view){ _p.ptr, _p.len }; }\n`;
						} else {
							status.code += `self${accessor}${field.name} = (nomen_view){0};\n`;
						}
					} else if (
						is_nullable_struct_type(field.type, status) ||
						is_nullable_scalar_type(field.type, status)
					) {
						// Default is either `null` (flag 0, value untouched) or a
						// struct/scalar value (copy it in, flag 1).
						const is_null =
							field.value.node_type === "value" && (field.value as any).value === "null";
						if (is_null) {
							status.code += `self${accessor}${has_flag_name(field.name)} = 0;\n`;
						} else {
							status.code += `self${accessor}${field.name} = `;
							build_node(field.value, status);
							status.code += `;\nself${accessor}${has_flag_name(field.name)} = 1;\n`;
						}
					} else {
						// A class's — or, B1 cutover, an OWNING struct's — plain
						// string field is always heap-owned (the init body's
						// reassignment `free(self->field.ptr)` and <Struct>_destroy
						// free it unconditionally), so a default must be
						// duplicated — a raw literal here would be freed as static
						// rodata. A heap-producing default is stored directly.
						// Non-mv value structs keep the raw store (their
						// field ownership is tracked per assignment).
						const field_is_class_string =
							(is_class || owns_strings_uniformly(node)) &&
							field.type.name === "string" &&
							!field.type.is_array &&
							!field.type.is_ref &&
							!field.type.is_view;
						const value_is_fresh_heap =
							!!field.value && is_owned_heap_temp(field.value as BaseNode, status);
						const wrap_dup = field_is_class_string && !value_is_fresh_heap;
						// A literal `null` default zero-initializes the string
						// field's pair — for a class OR a value struct. A bare
						// `0` (or nomen_str_dup(0)) would be a C type error, and
						// a NULL `.ptr` keeps the destroy-side free a no-op.
						const default_is_null =
							field.type.name === "string" &&
							!field.type.is_array &&
							!field.type.is_ref &&
							!field.type.is_view &&
							field.value.node_type === "value" &&
							(field.value as ValueNode).value === "null";
						status.code += `self${accessor}${field.name} = `;
						if (default_is_null) {
							status.code += `(nomen_string){0, 0}`;
						} else {
							if (wrap_dup) {
								status.code += `nomen_str_dup(`;
							}
							if (field.type.storage_kind === "heap_array" && field.value.node_type === "array") {
								emit_heap_array_literal(field.value as ArrayValuesNode, field.type, status);
							} else build_node(field.value, status);
							if (wrap_dup) {
								status.code += `)`;
							}
						}
						status.code += ";\n";
					}
				}
			}

			// Default fields from traits (mirrors the auto-init's block): a
			// custom `#init` left trait-declared defaults UNINITIALIZED — the
			// field held stack garbage, and the init body's first write
			// "reclaimed" it (freeing garbage — an AUDIT-STALE-FREE) while
			// reads saw garbage.
			for (let traitName of node.traits) {
				const trait = status.traits.find((n) => n.name === traitName) as TraitNode;
				if (!trait) continue;
				for (let field of trait.fields.filter(
					(f) => !node.fields.find((nf) => nf.name === f.name),
				)) {
					status.init_assigned_fields?.add(`self.${field.name}`);
					status.code += `self${accessor}${field.name}`;
					if (field.value) {
						status.code += " = ";
						// A class's — or, B1 cutover, an OWNING struct's —
						// trait-default string field is heap-owned (see the
						// auto-init's trait block).
						const wrap =
							(is_class || owns_strings_uniformly(node)) &&
							field.type.name === "string" &&
							!field.type.is_array &&
							!field.type.is_ref &&
							!is_owned_heap_temp(field.value as BaseNode, status);
						if (wrap) status.code += "nomen_str_dup(";
						emit_field_default_c(field, status);
						if (wrap) status.code += ")";
					}
					status.code += ";\n";
				}
			}

			// Build the custom init body. For structs, `self` is a local by-value
			// variable (self_is_local=true, field access uses `.`). For classes,
			// `self` is a heap pointer (self_is_local=false, self_is_ref=true,
			// field access uses `->`).
			const old_ref_params = status.function_ref_params;
			const old_class_vars = status.class_vars;
			const old_self_is_ref = status.self_is_ref;
			const old_self_is_local = status.self_is_local;
			const old_current_struct = status.current_struct;
			const old_return_type = status.function_return_type;
			const old_variadic_params = status.function_variadic_params;
			const old_current_function = status.current_function;
			status.function_ref_params = new Set<string>();
			const old_ref_locals = status.ref_local_vars;
			status.ref_local_vars = new Set<string>();
			const old_slot_locals = status.ref_slot_vars;
			status.ref_slot_vars = new Set<string>();
			// Seed with root-scope trait handles (visible from every body;
			// class_vars is reset per body — BUGS.md #5).
			status.class_vars = new Set<string>(status.trait_class_globals?.keys() ?? []);
			status.function_variadic_params = new Set<string>();
			status.self_is_ref = is_class;
			status.self_is_local = !is_class;
			status.current_struct = node;
			status.current_function = custom_init;
			status.function_return_type = custom_init.return_type;
			for (const p of custom_init.params) {
				if (p.is_variadic) {
					status.function_variadic_params!.add(p.name);
				}
				// Register a `ref` init param so body uses dereference it,
				// matching the pointer the signature (classify_param) now emits.
				// Class/trait-typed params follow the method loop's convention
				// (class_vars — the pointer IS the value); primitives go through
				// function_ref_params like a `ref` param of any free function.
				if (!p.is_self_param && (p.is_ref || p.type.is_ref)) {
					const p_struct = structs_named(status.structs, p.type.name).at(0);
					const p_trait = status.traits.find((t) => t.name === p.type.name);
					if (p_struct?.is_class || p_trait) {
						status.class_vars!.add(p.name);
					} else {
						status.function_ref_params!.add(p.name);
					}
				}
				// A STRUCT-typed non-ref param (e.g. a `mv Engine e` field
				// initializer) is ALSO passed by pointer (classify_param's
				// is_struct rule) — register it so body uses dereference
				// (`*e`), matching the signature. Without this a custom-init
				// field store emitted the pointer itself (`self.engine = e`).
				else if (
					!p.is_self_param &&
					!p.is_variadic &&
					p.type.name &&
					!p.type.is_array &&
					!p.type.is_view
				) {
					const p_struct = structs_named(status.structs, p.type.name).at(0);
					if (p_struct && !p_struct.is_simple_type && !p_struct.is_class) {
						status.function_ref_params!.add(p.name);
					}
				}
			}
			// Raw blocks inside a custom init see the same fat ABI as everywhere
			// else (see docs/MEMORY.md) — no thin aliases, no text rewriting.
			// The body is a scope of its own, like any function's: its temps
			// (an interpolation's `_param_N` copy of a string argument) are
			// freed before `return self`, not handed to whatever scope the
			// struct is being built in.
			const old_init_scope = status.scoped_declarations;
			status.scoped_declarations = enter_c_scope(status);
			const end_ref_string_entries = begin_ref_string_entries(custom_init, status);
			for (let child of custom_init.statements) {
				// Surface the statement's nested call-argument temps first, as a
				// block does (`self.b = Pair.twice(self.a)` otherwise declared
				// the `_param_N` temp in the middle of the assignment). A while
				// statement re-evaluates its own condition temps.
				if (child.node_type !== "while") emit_allocations(child, status);
				build_node(child, status, true);
			}
			end_ref_string_entries();
			if (statements_definitely_return(custom_init.statements)) {
				discard_string_field_records(status, status.scoped_declarations);
			} else {
				build_auto_free(status);
			}
			leave_c_scope(status);
			status.scoped_declarations = old_init_scope;
			restore_ownership_maps();
			status.code += `return self;\n`;
			status.code += `}\n`;
			status.function_ref_params = old_ref_params;
			status.ref_local_vars = old_ref_locals;
			status.ref_slot_vars = old_slot_locals;
			status.class_vars = old_class_vars;
			status.function_variadic_params = old_variadic_params;
			status.self_is_ref = old_self_is_ref;
			status.self_is_local = old_self_is_local;
			status.current_struct = old_current_struct;
			status.current_function = old_current_function;
			status.init_assigned_fields = old_init_assigned_fields;
			status.init_default_reclaimed_fields = old_init_default_reclaimed;
			status.heap_string_fields = old_init_heap_string_fields;
			status.variable_types = old_init_variable_types;
			status.function_return_type = old_return_type;
		}

		// Build all other struct functions (skip #init — handled above)
		build_struct_functions(node, status, true);
	}
	// The private field-wise `#init` a synthesized `copy()` builds with when
	// the written ones take other parameters (copy_synthesis): the auto
	// constructor's body, under the overload's label.
	const copy_shell = node.functions.find((f) => f.is_copy_shell_init);
	if (!custom_init || copy_shell) {
		const auto_label =
			custom_init && copy_shell ? mangled_label(copy_shell, node.name) : `${node.name}_init`;
		if (custom_init) status.headers += `${ctor_return} ${auto_label}(${field_params});\n`;
		// Auto-generated init. The local instance variable must not collide
		// with any field parameter (params are derived from field names), or
		// the local shadows the param and the field self-assigns garbage
		// (e.g. `struct Big { var int b }` → `Big b; … b.b = b;`). `_self`
		// matches the convention used by the method-build path above.
		const object_name = "_self";
		status.code += `${ctor_return} ${auto_label}(${field_params})\n{\n`;
		if (is_class) {
			status.code += `struct ${node.name}* ${object_name} = malloc(sizeof(struct ${node.name}));\n`;
		} else {
			status.code += `struct ${node.name} ${object_name};\n`;
		}
		if (layout_header_size(node) > 0) {
			if (node.traits.length) {
				status.code += `${object_name}${accessor}_vt = &_${node.name}_traits;\n`;
			} else if (!is_class) {
				// Constructed stamp (see the custom-init path): `_vt` non-zero
				// marks a constructed instance, so a mv Buffer's per-slot
				// destroy skips zeroed empty cap slots.
				status.code += `${object_name}${accessor}_vt = (void *)1;\n`;
			}
		}
		// Fields from the struct
		for (const field of node.fields) {
			if (
				field.type.is_view &&
				!field.type.is_array &&
				!is_nullable_struct_type(field.type, status)
			) {
				// A `view T` field: a REQUIRED field copies its (ptr, len)
				// param verbatim; a defaulted one borrows the default's
				// storage (a string literal wraps its fat value into the pair
				// form) or zeroes the pair. Nothing is duplicated — views are
				// borrows.
				if (!field.value) {
					status.code += `${object_name}${accessor}${field.name} = ${c_function_name(field.name)};\n`;
				} else if (field.type.name === "string") {
					status.code += `{ nomen_string _p = `;
					build_node(field.value, status);
					status.code += `; ${object_name}${accessor}${field.name} = (nomen_view){ _p.ptr, _p.len }; }\n`;
				} else {
					status.code += `${object_name}${accessor}${field.name} = (nomen_view){0};\n`;
				}
			} else if (field.type.storage_kind === "stack_array" && field.type.length && field.value) {
				// A defaulted fixed-size array field is not a ctor param: seed
				// the inline storage from the default. An array literal stores
				// element by element; a heap `Array` value (`Array.with(v, n)`)
				// moves its elements out of the 16-byte-header buffer, which is
				// then freed; any other fixed array value copies bytewise.
				emit_fixed_array_field_default(
					`${object_name}${accessor}${field.name}`,
					field.value,
					status,
					owned_fixed_string_array_length(node, field.type),
				);
			} else if (field.type.storage_kind === "stack_array" && field.type.length) {
				// Fixed-size stack array fields — use memcpy instead of assignment
				status.code += `memcpy(${object_name}${accessor}${field.name}, ${c_function_name(field.name)}, sizeof(${object_name}${accessor}${field.name}));\n`;
				// An owned `string[N]` field copies each element: the caller's
				// row (a local, or a hoisted literal row) frees its own at its
				// scope exit.
				emit_fixed_string_array_dup(
					`${object_name}${accessor}${field.name}`,
					owned_fixed_string_array_length(node, field.type),
					status,
				); // An OWNING element struct's string fields (trait-declared
				// included — class_destroy_fields merges them) arrive SHARING the
				// caller's row buffers: the row's per-element destroy frees its
				// own copies at its scope exit, so the field would hold dangling
				// pointers. strdup each in place — the same uniform-heap
				// normalization the single-string-field arms above apply.
				const elem_struct = structs_named(status.structs, field.type.name).find(
					(s) => !s.is_simple_type && !s.is_class && !s.is_generic,
				);
				if (elem_struct && owns_strings_uniformly(elem_struct)) {
					const arr_len = parseInt(
						(field.type.length as unknown as { value?: string }).value || "0",
					);
					for (const sf of class_destroy_fields(elem_struct, status)) {
						if (sf.type.is_ref || sf.type.is_view || sf.type.is_array) continue;
						if (sf.type.name !== "string") continue;
						for (let e = 0; e < arr_len; e++) {
							const slot = `${object_name}${accessor}${field.name}[${e}].${sf.name}`;
							status.code += `${slot}.ptr = ${slot}.ptr ? nomen_str_dup(${slot}).ptr : ${slot}.ptr;\n`;
						}
					}
				}
			} else if (
				(is_nullable_struct_type(field.type, status) ||
					is_nullable_scalar_type(field.type, status)) &&
				field.value
			) {
				// Nullable struct/scalar field with a default (typically `= null`).
				const is_null = field.value.node_type === "value" && (field.value as any).value === "null";
				if (is_null) {
					status.code += `${object_name}${accessor}${has_flag_name(field.name)} = 0;\n`;
				} else {
					status.code += `${object_name}${accessor}${field.name} = `;
					build_node(field.value, status);
					status.code += `;\n${object_name}${accessor}${has_flag_name(field.name)} = 1;\n`;
				}
			} else if (is_nullable_struct_type(field.type, status)) {
				// Nullable struct field WITHOUT a default: copy the value from
				// the param and forward the companion flag (the call site
				// passed `<field>_has` as a sibling C parameter).
				status.code += `${object_name}${accessor}${field.name} = *${c_function_name(field.name)};\n`;
				status.code += `${object_name}${accessor}${has_flag_name(field.name)} = ${has_flag_name(c_function_name(field.name))};\n`;
			} else if (is_nullable_scalar_type(field.type, status)) {
				// Nullable scalar field WITHOUT a default: copy the value from
				// the (by-value) param and forward the companion flag.
				status.code += `${object_name}${accessor}${field.name} = ${c_function_name(field.name)};\n`;
				status.code += `${object_name}${accessor}${has_flag_name(field.name)} = ${has_flag_name(c_function_name(field.name))};\n`;
			} else if (
				!field.type.is_ref &&
				!field.type.is_view &&
				!field.type.is_array &&
				(field.type.is_array
					? undefined
					: status.enums.find((e) => e.name === field.type.name && e.has_associated_data))
			) {
				// Enum-with-data field: take an OWNING copy of the incoming
				// blob (the helper strdups the active case's string payloads)
				// so the field's payloads are independent of the expression
				// temp — which may be reclaimed at its own scope exit.
				const field_enum_name = field.type.name;
				if (!field.value) {
					// Enum params pass BY VALUE (a tagged-union struct) — no
					// pointer dereference, unlike struct params.
					status.code += `${object_name}${accessor}${field.name} = ${field_enum_name}_copy(${c_function_name(field.name)});\n`;
				} else {
					status.code += `${object_name}${accessor}${field.name} = ${field_enum_name}_copy(`;
					build_node(field.value, status);
					status.code += `);\n`;
				}
			} else {
				// A class's — or, B1 cutover, an OWNING struct's — plain string
				// field is always heap-owned (freed unconditionally by
				// <Struct>_destroy): strdup the default / param value — it may
				// be a static literal or a borrow. A heap-producing default
				// (is_owned_heap_temp) is stored directly. Non-mv value
				// structs keep the raw store (their field ownership is tracked
				// per assignment / by Buffer stores). A `view T` field is a
				// non-mv pair — stored raw, never duplicated.
				const field_is_class_string =
					(is_class || owns_strings_uniformly(node)) &&
					field.type.name === "string" &&
					!field.type.is_array &&
					!field.type.is_ref &&
					!field.type.is_view;
				const value_is_fresh_heap =
					!!field.value && is_owned_heap_temp(field.value as BaseNode, status);
				const wrap_strdup = field_is_class_string && !value_is_fresh_heap;
				// A literal `null` default zero-initializes the string field's
				// pair — for a class OR a value struct. A bare `0` (or
				// nomen_str_dup(0)) would be a C type error, and a NULL `.ptr`
				// keeps the destroy-side free a no-op.
				const default_is_null =
					!!field.value &&
					field.type.name === "string" &&
					!field.type.is_array &&
					!field.type.is_ref &&
					!field.type.is_view &&
					field.value.node_type === "value" &&
					(field.value as ValueNode).value === "null";
				status.code += `${object_name}${accessor}${field.name} = `;
				if (default_is_null) {
					status.code += `(nomen_string){0, 0}`;
				} else if (wrap_strdup && !field.value) {
					// A class string field param is normally strdup'd (the
					// field is heap-owned and freed unconditionally at
					// destroy) — but a `null` argument has a NULL `.ptr`, and
					// nomen_str_dup strlens it. Guard on the ptr: a null pair
					// stores raw (free(NULL) is a no-op).
					const pname = c_function_name(field.name);
					status.code += `${pname}.ptr ? nomen_str_dup(${pname}) : ${pname}`;
				} else {
					if (wrap_strdup) {
						status.code += `nomen_str_dup(`;
					}
					if (
						field.value &&
						field.type.storage_kind === "heap_array" &&
						field.value.node_type === "array"
					) {
						emit_heap_array_literal(field.value as ArrayValuesNode, field.type, status);
					} else if (field.value) {
						emit_field_default_c(field, status);
					} else {
						// Struct params are passed by pointer — dereference when
						// assigning into a by-value field. Class fields are now
						// pointers themselves, so don't dereference the param.
						// Resolve a generic field type (e.g. `List<int>`) to its
						// mono struct so the pointer/value decision matches the
						// (already monomorphized) ctor signature.
						const field_struct = structs_named(
							status.structs,
							mono_struct_name(field.type, status),
						).find((s) => !s.is_simple_type);
						// A trait-typed param is the boxed handle the field holds
						// (B5), so it is stored as is, like a class pointer.
						// A heap `Array<T>` param is already the buffer pointer
						// the field holds — never the element struct by pointer
						// (the type name keys the ELEMENT).
						const is_heap_array = field.type.storage_kind === "heap_array";
						if (!is_heap_array && field_struct && !field_struct.is_class) {
							status.code += `*`;
						}
						// The param, as the ctor signature spells it (c_param_decl).
						status.code += c_function_name(field.name);
					}
					if (wrap_strdup) {
						status.code += `)`;
					}
				}
				status.code += ";\n";
			}
		}
		// Default fields from traits
		for (let traitName of node.traits) {
			const trait = status.traits.find((n) => n.name === traitName) as TraitNode;
			if (trait) {
				for (let field of trait.fields.filter(
					(f) => !node.fields.find((nf) => nf.name === f.name),
				)) {
					// TODO: Set the value properly
					status.code += `${object_name}${accessor}${field.name}`;
					if (field.value) {
						status.code += " = ";
						// A class's — or, B1 cutover, an OWNING struct's —
						// trait-default string field is heap-owned (see the field
						// loop above).
						const wrap =
							(is_class || owns_strings_uniformly(node)) &&
							field.type.name === "string" &&
							!field.type.is_array &&
							!field.type.is_ref &&
							!is_owned_heap_temp(field.value as BaseNode, status);
						if (wrap) status.code += "nomen_str_dup(";
						emit_field_default_c(field, status);
						if (wrap) status.code += ")";
					}
					status.code += ";\n";
				}
			}
		}
		status.code += `return ${object_name};\n`;
		status.code += `}\n`;

		if (!custom_init) build_struct_functions(node, status);
	}

	// Classes without a custom #destroy need an auto-generated X_destroy
	// function so that HandleBuffer<T>'s raw C block (which calls T_destroy)
	// can link. The function recursively destroys class-typed fields, then
	// returns — the caller (e.g. HandleBuffer) calls free() afterwards.
	if (is_class && !node.functions.find((f) => f.name === "#destroy")) {
		build_auto_destroy(node, status);
	} else if (
		!is_class &&
		!node.functions.find((f) => f.name === "#destroy") &&
		struct_needs_auto_destroy(node, status)
	) {
		// A value struct that owns heap data through its fields (e.g.
		// `struct Person { var string name }`) needs an auto-generated
		// <Struct>_destroy: Buffer<T> calls T_destroy per element when T is
		// a mv value struct (per-element destroy on replace / scope
		// exit), and trait-conforming mv value structs dispatch destroy
		// through the vtable when boxed into HandleBuffer<Trait>. Without
		// this, mv value struct elements in containers would leak their
		// string/class fields.
		build_auto_destroy(node, status);
	}
	if (needs_full_drop(node, status)) {
		build_full_drop(node, status);
	}
	// `<Box_T>_box_clone` helpers the raw bodies call (Array<Box<T>> copies).
	for (const box of box_clone_refs(node, status.structs)) ensure_box_clone(box, status);

	status.headers += "\n";
	status.code += "\n";
}

/**
 * Give a function body its own name-keyed ownership maps (the C names they
 * key are per-function locals); returns the restore. Mirrors the reset
 * block in build_struct_functions / build_function_node.
 */
function reset_name_keyed_ownership(
	status: BuildStatus,
	is_library: boolean | undefined,
): () => void {
	const saved = {
		c_mv_owns_flags: status.c_mv_owns_flags,
		c_alias_owns_flags: status.c_alias_owns_flags,
		alias_decl_frames: status.alias_decl_frames,
		class_alias_vars: status.class_alias_vars,
		class_alias_source_map: status.class_alias_source_map,
		aliased_class_sources: status.aliased_class_sources,
		heap_strings: status.heap_strings,
		moved: status.moved,
		pending_mv_owns_sets: status.pending_mv_owns_sets,
		string_borrow_vars: status.string_borrow_vars,
		moved_string_vars: status.moved_string_vars,
		owned_string_vars: status.owned_string_vars,
	};
	status.c_mv_owns_flags = global_moved_flags(status, is_library);
	status.c_alias_owns_flags = new Map();
	status.alias_decl_frames = new Map();
	status.class_alias_vars = new Set();
	status.class_alias_source_map = new Map();
	status.aliased_class_sources = new Set();
	status.heap_strings = new Set();
	status.moved = new Set();
	status.pending_mv_owns_sets = undefined;
	status.string_borrow_vars = new Set();
	status.moved_string_vars = new Set();
	status.owned_string_vars = new Set();
	return () => Object.assign(status, saved);
}

function build_struct_traits(node: StructNode, status: BuildStatus) {
	// Build the per-trait function-pointer tables (one entry per trait method —
	// the struct's override if present, else the trait's default body — then a
	// get/set pair per trait field).
	for (let traitName of node.traits) {
		// E.g. int* _Dog_Animal_vtable_[4];
		status.code += `void *_${node.name}_${traitName}_funcs[] = {`;
		const trait = status.traits.find((n) => n.name === traitName) as TraitNode;
		status.code += trait.functions
			.map(
				(f) =>
					`${node.functions.find((tf) => tf.name === f.name) !== undefined ? node.name : trait.name}_${f.name}`,
			)
			.join(", ");
		if (trait.functions.length && trait.fields.length) {
			status.code += ", ";
		}
		status.code += trait.fields
			.map((f) => `get_${node.name}_${f.name}, set_${node.name}_${f.name}`)
			.join(", ");
		// Field and flag address accessors (utils/trait_field_lvalue.ts).
		for (const f of trait.fields) {
			const has = trait_field_has_flag(f.type, status) ? `hasaddr_${node.name}_${f.name}` : "NULL";
			status.code += `, addr_${node.name}_${f.name}, ${has}`;
		}
		status.code += `};\n`;
	}

	// Per-struct destroy function-pointer table, or NULL if the struct has
	// no destroy function. Slot [0] of _<Struct>_traits (below) holds the
	// address of this table (or NULL); a trait-typed collection
	// (HandleBuffer<Trait>) dispatches destroy polymorphically by loading
	// [obj] → [vtable, #0] → [destroy_funcs, #0] → the concrete destroy.
	// This is independent of which trait the collection is typed by — every
	// trait-conforming struct has the same vtable prefix layout. The destroy
	// fn exists when the struct has a user #destroy, is a class
	// (auto-destroy), or owns heap data through its fields (auto-destroy).
	// For structs without any of these, the slot is NULL and the
	// dispatcher's NULL check short-circuits. (Non-trait mv value
	// structs also get a standalone destroy fn from build_auto_destroy, but
	// don't need the vtable — Buffer calls it directly.)
	// STRUCT_PLAN_3 B4: a trait-conforming struct's slot must agree with the
	// aarch64 backend — `struct_needs_auto_destroy` (string fields included),
	// because boxed conformers normalize their string fields to heap and the
	// dispatched destroy is what frees them.
	const has_destroy_fn =
		!!node.functions.find((f) => f.name === "#destroy") ||
		!!node.is_class ||
		(node.traits.length > 0 && struct_needs_auto_destroy(node, status));
	if (has_destroy_fn) {
		let destroy_label = `${node.name}_destroy`;
		// STRUCT_PLAN_3 B1 cutover: an OWNING struct with a USER `#destroy`
		// — the dispatched destroy (vtable slot / trait shim) must also free
		// the uniformly-heap string fields, which the user body does not.
		// Wrap it: `<T>_owning_destroy` calls the user destroy, then frees
		// the plain string fields and recurses into nested mv value
		// structs (their auto/user destroy frees their own). The LOCAL
		// scope-exit walker (emit_struct_destroys) keeps calling
		// `<T>_destroy` + its own field walk — it never dispatches through
		// the slot, so the wrapper cannot double-fire there.
		if (owns_strings_uniformly(node) && !!node.functions.find((f) => f.name === "#destroy")) {
			const wrapper = `${node.name}_owning_destroy`;
			status.headers += `void ${wrapper}(struct ${node.name} *self);\n`;
			status.code += `void ${wrapper}(struct ${node.name} *self)\n{\n`;
			status.code += `${node.name}_destroy(self);\n`;
			for (const field of class_destroy_fields(node, status)) {
				if (field.type.is_ref || field.type.is_view || field.type.is_array) continue;
				if (field.type.name === "string") {
					status.code += `free(self->${field.name}.ptr);\n`;
					continue;
				}
				const mono_name = mono_type_name(field.type);
				const field_struct = structs_named(status.structs, mono_name).find(
					(s) => !s.is_simple_type && !s.is_class,
				);
				if (field_struct && struct_needs_auto_destroy(field_struct, status)) {
					status.code += `${field_struct.name}_destroy(&self->${field.name});\n`;
				}
			}
			status.code += `}\n`;
			destroy_label = wrapper;
		}
		status.headers += `void ${destroy_label}(struct ${node.name} *);\n`;
		status.code += `void *_${node.name}_destroy_funcs[] = {${destroy_label}};\n`;
	}
	const destroy_slot = has_destroy_fn ? `&_${node.name}_destroy_funcs` : `NULL`;

	// Build the vtable that points to the above table by index. The destroy
	// slot at index 0 is present (NULL when the struct has no destroy); real
	// trait tables follow at indices 1..traits.length, so _get_trait_func
	// shifts trait_index by 1 to skip the destroy slot.
	// E.g. void *_Dog_traits[] = {&_Dog_destroy_funcs, NULL, NULL, &_<...>_funcs};
	status.code += `void *_${node.name}_traits[] = {`;
	status.code += [destroy_slot]
		.concat(
			trait_slot_names(status).map((t) => {
				if (node.traits.includes(t)) {
					return `&_${node.name}_${t}_funcs`;
				} else {
					return "NULL";
				}
			}),
		)
		.join(", ");
	status.code += `};\n`;
}

/**
 * Build a C parameter declaration as a string (type + name), applying the same
 * `struct` prefix and pointer rules as build_parameter_node. Used where the
 * signature needs to be captured as a string (e.g. constructor declarations)
 * rather than emitted directly to status.code. Classification is shared via
 * classify_param; flags are optional because the field-derived auto-init form
 * carries none (fields cannot be `ref`, and their params default to `const`).
 */
function c_param_decl(
	type: Type,
	name: string,
	status: BuildStatus,
	flags?: { is_ref?: boolean; declaration?: string },
): string {
	// Reserved C/ObjC names (`id`, `send`) are emitted renamed, as the body
	// and build_parameter_node spell them.
	name = c_function_name(name);
	// A `view T` parameter is the universal non-mv (ptr, len) slice
	// struct, passed by value (mirrors build_parameter_node and the aarch64
	// register-pair convention).
	if (type.is_view) {
		return `nomen_view ${name}`;
	}
	// A heap `Array<T>` param is a `struct Array_<T>*` (the value owns a heap
	// buffer with a length header), not a raw element pointer.
	if (type.storage_kind === "heap_array") {
		return `struct Array_${type.name} *${name}`;
	}
	// A generic field type applied to concrete args (e.g. `List<int>`) lowers
	// to its monomorphized struct (`struct List_int *`) — the bare generic
	// has no emitted body, so a `struct List *` param would be an incomplete
	// type and the field assignment a type conflict. Mirrors the mono rewrite
	// in build_parameter_node for free-function params.
	const type_name = mono_struct_name(type, status);
	const cls = classify_param(type, type_name, flags ?? {}, status);
	let out = "";
	// Struct/trait params use the `struct Tag` form (the tag is never mangled,
	// only the typedef is) — emit the plain name, not c_type's typedef.
	if (cls.is_struct) {
		out += `struct ${type_name}`;
	} else {
		out += c_type(type_name);
	}
	if (cls.wants_pointer) {
		out += ` *`;
	} else {
		out += ` `;
	}
	out += name;
	return out;
}

/**
 * A System struct's generic-method specializations only the program calls
 * (`set.add(ch)` → `ChannelSet_add_int`): the struct and its other methods
 * live in the precompiled system object, which can't hold a per-program
 * specialization, so the user TU emits just these.
 */
export function build_struct_user_specializations(node: StructNode, status: BuildStatus) {
	const funcs = node.functions.filter((f) => f.is_extension || f.method_specialization === "user");
	if (!funcs.length) return;
	for (const func of funcs) ensure_runtime_for_method(func, status);
	const [added, specialized] = [true, false].map((x) =>
		funcs.filter((f) => !!f.is_extension === x),
	);
	emit_library_code(node.is_library, () =>
		build_struct_functions(node, status, false, specialized),
	);
	emit_library_code(false, () => build_struct_functions(node, status, false, added));
}

function build_struct_functions(
	node: StructNode,
	status: BuildStatus,
	skip_init = false,
	only?: FunctionNode[],
) {
	// Build the struct's functions
	const old_current_struct = status.current_struct;
	status.current_struct = node;
	for (let func of only ?? node.functions) {
		if (func.is_extension && !only) {
			// The program's own code, in a library struct.
			emit_library_code(false, () => build_struct_functions(node, status, skip_init, [func]));
			continue;
		}
		if (func.name === "#init" && !func.has_body) {
			continue;
		}
		if (func.name === "#init" && skip_init) {
			continue;
		}
		if (func.is_foreign) {
			build_foreign(func, status, node);
			continue;
		}
		if (func.body_skipped) {
			(status.skipped_labels ??= []).push(
				is_overloaded(node, func.name)
					? mangled_label(func, node.name)
					: `${node.name}_${func.name.replace(/#/g, "")}`,
			);
			continue;
		}

		const old_ref_params = status.function_ref_params;
		const old_ref_locals = status.ref_local_vars;
		status.ref_local_vars = new Set<string>();
		const old_slot_locals = status.ref_slot_vars;
		status.ref_slot_vars = new Set<string>();
		const old_self_is_ref = status.self_is_ref;
		const old_class_vars = status.class_vars;
		const old_ref_class_params = status.ref_class_params;
		const old_ref_class_param_types = status.ref_class_param_types;
		const old_scoped_declarations = status.scoped_declarations;
		// variable_types is a per-body NAME→Type map (see build_function_node):
		// it must be FRESH for every body, or a name reused across bodies
		// inherits the earlier body's type — a float param named `v` picked up
		// a view-string local `v` from an earlier function build and the
		// view-only `to_string`/`.length` arms mis-lowered it (the C backend
		// emitted a view-copy of a double; aarch64 crashed).
		const old_variable_types = status.variable_types;
		status.variable_types = new Map();
		const old_borrow_only = status.c_borrow_only_strings;
		const old_force_heap = status.force_heap_strings;
		const old_heap_array_vars = status.heap_array_vars;
		status.heap_array_vars = undefined;
		const old_owned_array_params = status.owned_array_params;
		status.owned_array_params = undefined;
		const old_moved_heap_arrays = status.c_moved_heap_arrays;
		status.c_moved_heap_arrays = undefined;
		const old_stack_array_lengths = status.stack_array_lengths;
		status.stack_array_lengths = undefined;
		const old_return_type = status.function_return_type;
		const old_function_name = status.current_function_name;
		const old_current_function = status.current_function;
		status.current_function = func;
		const old_view_params = status.function_view_params;
		status.function_view_params = new Set<string>();
		const old_method_variadic_params = status.function_variadic_params;
		status.function_variadic_params = new Set<string>();
		status.current_function_name = func.name;
		status.function_ref_params = new Set<string>();
		status.class_vars = new Set<string>();
		status.ref_class_params = new Set<string>();
		status.ref_class_param_types = new Map();
		status.scoped_declarations = enter_c_scope(status);
		status.c_borrow_only_strings = scan_borrow_only_strings(func);
		// String-ownership sets are name-keyed and must be per-function, like
		// build_function_node's resets: `const string digits = "0123…"` in
		// int_base/uint_base recorded a borrow-only mark that bled into the
		// UNRELATED local `digits` of the later int_pattern — its auto-free
		// was suppressed (borrowed strings are never freed) and every call
		// leaked the displaced value. Save/restore so each function sees only
		// its own marks.
		const old_string_borrow_vars = status.string_borrow_vars;
		status.string_borrow_vars = new Set();
		const old_moved_string_vars = status.moved_string_vars;
		status.moved_string_vars = new Set();
		const old_owned_string_vars = status.owned_string_vars;
		status.owned_string_vars = new Set();
		// The remaining name-keyed ownership/alias maps are per-body for the
		// same reason (see build_function_node's reset block): methods are a
		// second function-emission path, and a mark left by one method would
		// otherwise answer a LATER method's same-named local. The
		// c_mv_owns_flags leak that surfaced this: `BigInt.mul_toom3`'s
		// `var sb = BigInt()` registered `_mv_owns_sb`, and the later-built
		// `Format.float_grouped` (a StringBuilder local also named `sb`, a
		// struct that needs destroy but is not owning, so it registers no
		// flag of its own) emitted `if (!_mv_owns_sb) { ... }` with no
		// declaration in its frame — an undeclared-identifier compile error
		// of the generated C. Variables cannot be shared across functions.
		const old_mv_owns_flags = status.c_mv_owns_flags;
		status.c_mv_owns_flags = global_moved_flags(status, node.is_library);
		const old_alias_owns_flags = status.c_alias_owns_flags;
		status.c_alias_owns_flags = new Map();
		const old_alias_decl_frames = status.alias_decl_frames;
		status.alias_decl_frames = new Map();
		const old_class_alias_vars = status.class_alias_vars;
		status.class_alias_vars = new Set();
		const old_class_alias_source_map = status.class_alias_source_map;
		status.class_alias_source_map = new Map();
		const old_aliased_class_sources = status.aliased_class_sources;
		status.aliased_class_sources = new Set();
		const old_heap_strings = status.heap_strings;
		status.heap_strings = new Set();
		// heap_string_fields is name-keyed too ("var.field"): records cross a
		// call boundary only deliberately, via the call-site ref-param write
		// transfer (see build_function_node).
		const old_heap_string_fields = status.heap_string_fields;
		status.heap_string_fields = undefined;
		const old_moved = status.moved;
		status.moved = new Set();
		const old_pending_mv_owns = status.pending_mv_owns_sets;
		status.pending_mv_owns_sets = undefined;
		// Shared with the aarch64 backend (see build_function_node): force
		// heap ownership for string vars that receive a heap value later.
		status.force_heap_strings = scan_force_heap_strings(
			func.statements ?? [],
			status.structs,
			func.params,
		);
		status.function_return_type = func.return_type;
		// A nullable struct/scalar method return signals null-ness through
		// the hidden `_ret_has` out-parameter (declared above), mirroring
		// free functions.
		const old_nullable_ret_has = status.nullable_ret_has_param;
		if (
			is_nullable_struct_type(func.return_type, status) ||
			is_nullable_scalar_type(func.return_type, status) ||
			is_nullable_enum_with_data(func.return_type, status)
		) {
			status.nullable_ret_has_param = "_ret_has";
		} else {
			status.nullable_ret_has_param = undefined;
		}
		const self_param = func.params[0]?.is_self_param ? func.params[0] : null;
		status.self_is_ref = !!self_param?.is_ref || self_param?.declaration === "var";
		// Raw blocks see fat strings directly: bodies access a C `char*`
		// via the explicit `.ptr` half — in T-generic container monos the
		// checker's T substitution already wrote nomen_string-typed bodies.
		// No shims, no thin ABI (see docs/MEMORY.md).
		for (let param of func.params) {
			// A `view T` param lowers to a by-value nomen_view — record its
			// name so call sites / declarations inside this body recognize
			// bare uses as view VALUES (no owned→view re-wrap).
			if (param.type.is_view && !param.is_self_param) {
				status.function_view_params.add(param.name);
			}
			// A variadic pack is an element pointer plus `_name_len`, read as
			// an array (see build_function_node).
			if (param.is_variadic) {
				status.function_variadic_params!.add(param.name);
				continue;
			}
			// A heap-array param (a nested array's row `T`) is its buffer
			// pointer passed by value, whatever its element type is.
			const param_struct =
				param.type.is_array_heap || param.type.is_view
					? undefined
					: structs_named(status.structs, param.type.name).at(0);
			const param_trait =
				param.type.is_array_heap || param.type.is_view
					? undefined
					: status.traits.find((t) => t.name === param.type.name);
			// Only struct/trait/self/ref params and non-simple `var` params are
			// emitted as pointers (see build_parameter_node). A `var int x` is
			// by-value, so it must NOT be in function_ref_params. A method of
			// a SIMPLE-TYPE struct (int/uint/bool/char/floats) also receives
			// `self` by value (c_type spelling, no struct tag), so its self
			// must not be dereferenced at use sites either.
			const is_pointer_param =
				(param.is_self_param && !node.is_simple_type) ||
				(param_struct && !param_struct.is_simple_type) ||
				param_trait ||
				param.is_ref ||
				param.type.is_ref ||
				(param.declaration === "var" && param_struct && !param_struct.is_simple_type);
			if (is_pointer_param) {
				if (param_struct?.is_class || param_trait) {
					// Class params AND trait-typed params are pointers but must
					// NOT be dereferenced at value-use sites — the pointer IS
					// the value. A trait-typed param is a pointer to a
					// heap-allocated, vtable-bearing struct (a class instance
					// or a boxed value struct), so `value` (not `*value`)
					// flows into raw `T`-typed slots like Buffer.store_int.
					// Track them in class_vars instead of function_ref_params.
					status.class_vars.add(param.name);
					// A `ref` class param is emitted as a double pointer
					// (`struct T **`), mirroring top-level functions. Track it
					// so use sites dereference once (`(*name)`) and call sites
					// forward the double pointer as-is to another ref param.
					if (
						param_struct?.is_class &&
						(param.is_ref || param.type.is_ref) &&
						!param.is_self_param
					) {
						status.ref_class_params.add(param.name);
						status.ref_class_param_types!.set(param.name, param.type);
					}
				} else {
					status.function_ref_params.add(param.name);
				}
			}
		}

		// A `mv` class param transfers ownership to the callee — register it
		// as a scoped declaration so build_auto_free destroys+frees it at the
		// method's exit, mirroring build_function_node (and skipping params
		// whose ownership escapes into an outliving value — the same
		// consumed-scan the top-level path uses). A `mv` param of an
		// mv VALUE-struct type rides by address: the callee owns the
		// CONTENTS, so the scoped destroy reclaims the fields' resources at
		// `(*param)` (never a free — the storage is the caller's).
		for (const param of func.params) {
			if (param.is_self_param) continue;
			if (!param.is_moved) continue;
			// A `mv ...T` pack of owning values: reclaim each element at exit
			// unless the body lets the pack escape (see build_function_node).
			if (param.is_variadic) {
				if (
					moved_variadic_elem_struct(func, param, status) ??
					moved_variadic_elem_trait(func, param, status)
				) {
					const decl = new DeclarationNode(param.start, "private", "mv", param.name, param.type);
					decl.moved_variadic_param = true;
					status.scoped_declarations.push(decl);
				}
				continue;
			}
			// A `mv Array<T>` param: the callee owns the buffer like a local
			// (see build_function_node) — freed at exit unless moved out.
			if (param.type.is_array) {
				if (param.type.storage_kind === "heap_array" && !param.type.is_ref && !param.type.is_view) {
					if (!status.heap_array_vars) status.heap_array_vars = new Set();
					status.heap_array_vars.add(param.name);
					if (!status.owned_array_params) status.owned_array_params = new Map();
					status.owned_array_params.set(param.name, param.type);
					status.scoped_declarations.push(
						new DeclarationNode(param.start, "private", "var", param.name, param.type),
					);
				}
				continue;
			}
			const named_struct = structs_named(status.structs, param.type.name).at(0);
			// A generic container param (`mv List<string>`) names the template;
			// its teardown is the instantiation's.
			const param_struct =
				named_struct?.is_generic && param.type.type_args?.length
					? structs_named(status.structs, mono_type_name(param.type)).at(0)
					: named_struct;
			// D3 transfer: a `mv string` param owns its buffer — register it
			// like a heap `var string` local so the scope-exit auto-free
			// reclaims it (guarded on the `_mv_owns_` flag declared after the
			// signature above). Mirrors build_function_node's free-function
			// registration for methods.
			if (param_is_string_transfer(func, param)) {
				status.scoped_declarations.push(
					new DeclarationNode(param.start, "private", "var", param.name, param.type),
				);
				if (!status.heap_strings) status.heap_strings = new Set();
				status.heap_strings.add(param.name);
				if (!status.c_mv_owns_flags) status.c_mv_owns_flags = new Map();
				status.c_mv_owns_flags.set(param.name, `_mv_owns_${c_function_name(param.name)}`);
				continue;
			}
			if (
				param_struct?.is_class &&
				!moved_param_is_consumed(func, param.name, param_struct.name, status.structs, status.traits)
			) {
				const pname = c_function_name(param.name);
				status.scoped_declarations.push(
					new DeclarationNode(param.start, "private", "mv", pname, param.type),
				);
			} else if (
				param_struct &&
				!param_struct.is_class &&
				!param_struct.is_simple_type &&
				!param_struct.is_generic &&
				!param.type.is_nullable &&
				struct_needs_destroy(param_struct, status) &&
				!moved_param_is_consumed(func, param.name, param_struct.name, status.structs, status.traits)
			) {
				const pname = c_function_name(param.name);
				const decl = new DeclarationNode(param.start, "private", "mv", pname, param.type);
				decl.moved_value_struct_param = true;
				// A finisher's `self`: the fields are freed, `#destroy` is not.
				if (func.is_final && param === func.params[0]) decl.skip_user_destroy = true;
				// The record-free loop emits the recorded heap string fields
				// through the param POINTER (`->`).
				decl.string_fields_via_pointer = true;
				status.scoped_declarations.push(decl);
			}
		}

		// Define the function
		// HACK: Need to map names to types
		// Raw C bodies see fat `nomen_string` values directly —
		// the function emits under its REAL label with its fat signature,
		// and a C `char*` is an explicit `.ptr` (see docs/MEMORY.md).
		// The signature builds into a scratch buffer so its text can be
		// copied to the header without a substring of (and a full-rope
		// flatten of) the accumulated code — see code_scratch.ts. The
		// buffer-swap inside (build_struct_body writing the header) composes:
		// it round-trips the scratch string through status.headers.
		const saved_sig = begin_code_scratch(status);
		let return_type = func.return_type.name || "void";
		// For methods of specialized generic structs (e.g. Array_int),
		// replace generic return type (e.g. Array) with the specialized name
		// so downstream checks can detect array return types.
		if (return_type !== node.name && node.name.startsWith(return_type + "_")) {
			return_type = node.name;
		}
		const returns_array_data =
			(func.return_type.type_args?.length ?? 0) > 0 && return_type === "Array";
		const func_label_name = is_overloaded(node, func.name)
			? mangled_label(func, node.name)
			: `${node.name}_${func.name.replace(/#/g, "")}`;
		const emit_label = func_label_name;
		if (func.return_type.is_array_heap && array_row_type(node.name.slice("Array_".length))) {
			// A row-keyed Array mono (`Array_Array_int`) returning `T`: the
			// row's heap buffer pointer (docs/ARRAY_NESTED_MONO.md).
			status.code += `struct Array_${func.return_type.name} *${emit_label}(`;
		} else if (func.return_type.is_array) {
			// Returning array data pointer (e.g. out Array<T> becomes T[] after monomorphization)
			// The #arch: c block returns void* containing struct header + data
			status.code += `void* ${emit_label}(`;
		} else if (func.return_type.is_pointer) {
			// A `ptr T` return is a bare machine word (`T*`) — the
			// element-borrow primitive's shape (docs/HANDLERS.md Stage 4).
			// Traits spell with the struct tag (`struct Speaker*`).
			const elem_c = status.traits.find((t) => t.name === func.return_type.name)
				? `struct ${func.return_type.name}`
				: pointer_element_c_type(func.return_type, status);
			status.code += `${elem_c}* ${emit_label}(`;
		} else if (returns_array_data) {
			// Returning Array<T> data — use T* (e.g. with returns int*)
			const elem_type = c_type(func.return_type.type_args![0].name);
			status.code += `${elem_type}* ${emit_label}(`;
		} else if (return_type.startsWith("Array_")) {
			// Array struct types (e.g. Array_int) return void* (pointer to heap buffer
			// with header + data layout). The #arch: c block allocates the buffer.
			status.code += `void* ${emit_label}(`;
		} else if (func.return_type.is_view) {
			// A `view T` return is a non-mv (ptr, len) slice returned by
			// value. Every view lowers to the universal nomen_view struct.
			status.code += `nomen_view ${emit_label}(`;
		} else {
			// Monomorphize generic container returns (`out List<VLine>` →
			// `struct List_VLine`) — the bare generic has no emitted body,
			// so a bare `struct List` return is an incomplete type. No-op
			// for non-generic returns. Mirrors build_function_node.
			const mono_return_type = mono_type_name(func.return_type);
			const return_struct = structs_named(status.structs, mono_return_type).find(
				(s) => !s.is_simple_type,
			);
			const return_trait = status.traits.find((t) => t.name === mono_return_type);
			// A method that RETURNS a value struct by value needs that struct's
			// full typedef at its signature. The signature is forward-declared
			// in the HEADER, but only `struct T;` lives there — so emit the
			// full typedef to the header on demand. The `emitted_struct_bodies`
			// guard makes this a one-time emission (the late code-body pass then
			// no-ops), avoiding a redefinition. Buffer-swap so build_struct_body
			// (which writes status.code) appends to the header instead.
			if (return_struct && !return_struct.is_class) {
				build_struct_body_to_header(return_struct, status);
			}
			// A struct/trait return uses the `struct Tag` form (tag never
			// mangled); otherwise emit the typedef/primitive via c_type.
			if (return_struct || return_trait) {
				status.code += `struct ${mono_return_type}`;
			} else {
				status.code += `${c_type(return_type)}`;
			}
			// Class return types are pointers (heap-allocated). Trait-typed
			// return types are also pointers — every trait-typed value in a
			// monomorphized container context (e.g. `T List_T_at(...)`) is a
			// pointer to a heap-allocated, vtable-bearing struct (a class
			// instance or a boxed value struct). Emitting the bare typedef
			// would treat it as a value type, which can't be initialised from
			// `0L` (null) or from `load_int()`'s long return.
			if (return_struct?.is_class || return_trait) {
				status.code += `*`;
			}
			status.code += ` ${emit_label}(`;
		}
		for (let i = 0; i < func.params.length; i++) {
			if (i > 0) {
				status.code += ", ";
			}
			// A variadic pack is `long long _name_len, T *name` (mirroring
			// build_function_node).
			if (func.params[i].is_variadic) {
				status.code += `long long _${func.params[i].name}_len, `;
			}
			build_parameter_node(func.params[i], status);
			// A nullable struct/scalar parameter (`T? p`) takes a companion
			// `unsigned char <name>_has` flag as the very next C parameter
			// (mirrors build_function_node; call sites forward the flag).
			if (
				!func.params[i].is_self_param &&
				(is_nullable_struct_type(func.params[i].type, status) ||
					is_nullable_scalar_type(func.params[i].type, status))
			) {
				status.code += `, unsigned char ${has_flag_name(c_function_name(func.params[i].name))}`;
			}
		}
		// A nullable RETURN type (struct, scalar, or enum-with-data) adds a
		// hidden `unsigned char *_ret_has` out-parameter, mirroring free
		// functions.
		if (
			is_nullable_struct_type(func.return_type, status) ||
			is_nullable_scalar_type(func.return_type, status) ||
			is_nullable_enum_with_data(func.return_type, status)
		) {
			if (func.params.length > 0) status.code += `, `;
			status.code += `unsigned char *_ret_has`;
		}
		status.code += `)`;

		// Emit forward declarations for any struct types referenced in the
		// function signature that haven't been declared yet. This handles
		// cases where a monomorphized container (e.g. List_Animal) references
		// a user-defined class (e.g. Animal) that is nested inside main and
		// hasn't been forward-declared at this point in the header.
		forward_decl_referenced_types(func, status);

		// TODO: Only if top-level
		const signature = end_code_scratch(status, saved_sig);
		status.code += c_line_directive(status.debug, func.start);
		status.code += signature;
		status.headers += `${signature};\n`;

		status.code += `\n{\n`;
		const before_body = begin_code_scratch(status);
		emit_c_trace(
			status,
			func_label_name,
			`${node.name}.${func.name}`,
			node.is_library && !func.is_extension,
		);

		// D3 transfer: a `mv string` method parameter owns its buffer —
		// declare its runtime owns-flag up front (mirrors build_function_node's
		// prologue; the auto-free free is guarded on it, so a consuming
		// `field = mv p` store or a forwarded `mv p` argument skips the free
		// while a conditional consumption keeps the not-taken paths freeing).
		for (const p of func.params) {
			if (param_is_string_transfer(func, p)) {
				status.code += mv_owns_flag_decl(`_mv_owns_${c_function_name(p.name)}`);
			}
		}

		// STRUCT_PLAN_3 N3: a class instance's destroy invalidates every
		// WeakHandle slot holding it (generation bump) — before anything
		// else, so the body's own teardown cannot resurrect a stale handle.
		if (func.name === "#destroy" && node.is_class) {
			ensure_weak_runtime(status);
			status.code += `__nomen_weak_invalidate(self);\n`;
		}

		// A by-value `self` is read through the pointer like every other
		// receiver (`self->field`, see build_value_node). The former
		// `struct T _self = *self;` copy had no readers left — it was a dead
		// struct copy per call (-Wunused-variable) — so only the type
		// registration remains.
		if (
			!node.is_simple_type &&
			func.params[0]?.is_self_param &&
			!func.params[0]?.is_ref &&
			func.params[0]?.declaration !== "var"
		) {
			if (!status.variable_types) status.variable_types = new Map();
			status.variable_types.set("self", new Type(node.name));
		}
		// If this Buffer_<T> method targets a mv element type — a value
		// struct with string/nested-mv fields, OR a `string` primitive —
		// emit a specialized body (deep-copy on store, per-element destroy)
		// instead of the raw primitive block. The raw block assumes trivially
		// destructible elements and would leak/double-free mv fields.
		const owning_elem = owning_buffer_element(node, status);
		const owning_enum = owning_buffer_enum_element(node, status);
		const specialized =
			(owning_enum && emit_owning_buffer_enum_body(func.name, owning_enum, status)) ||
			(owning_elem && emit_owning_buffer_body(func.name, owning_elem, status)) ||
			(owning_buffer_is_string_elem(node) && emit_owning_buffer_string_body(func.name, status)) ||
			(func.name === "modify" && emit_trivial_struct_modify_T(node, status));
		if (!specialized) {
			emit_method_body_from_nir(func, status);
		}
		// A user `#destroy` on a CLASS must still free the class's plain
		// string fields after the body — they are always heap-owned (`_init`
		// strdup's defaults/args, assignments strdup non-heap RHS), so not
		// freeing them leaks. Mirrors build_auto_destroy and the aarch64
		// backend's build_destroy_function (emit_field_destroys).
		if (func.name === "#destroy" && node.is_class) {
			for (const field of class_destroy_fields(node, status)) {
				if (field.type.is_ref || field.type.is_array || field.type.is_view) continue;
				if (field.type.name === "string") {
					status.code += `free(self->${field.name}.ptr);\n`;
				}
			}
		}
		// Always run auto_free at function exit (see build_function_node): a
		// conditional early return still falls through, and those fall-through
		// declarations must be reclaimed.
		build_auto_free(status);
		const body = end_code_scratch(status, before_body);
		status.code += mark_unused_params(signature, body);
		status.code += body;
		status.code += `}\n`;
		status.code += c_line_reset(status.debug);
		status.function_ref_params = old_ref_params;
		status.class_vars = old_class_vars;
		status.ref_class_params = old_ref_class_params;
		status.ref_class_param_types = old_ref_class_param_types;
		status.self_is_ref = old_self_is_ref;
		leave_c_scope(status);
		status.scoped_declarations = old_scoped_declarations;
		status.c_borrow_only_strings = old_borrow_only;
		status.force_heap_strings = old_force_heap;
		status.heap_array_vars = old_heap_array_vars;
		status.owned_array_params = old_owned_array_params;
		status.c_moved_heap_arrays = old_moved_heap_arrays;
		status.stack_array_lengths = old_stack_array_lengths;
		status.function_return_type = old_return_type;
		status.nullable_ret_has_param = old_nullable_ret_has;
		status.current_function_name = old_function_name;
		status.current_function = old_current_function;
		status.function_view_params = old_view_params;
		status.function_variadic_params = old_method_variadic_params;
		status.function_ref_params = old_ref_params;
		status.ref_local_vars = old_ref_locals;
		status.ref_slot_vars = old_slot_locals;
		status.variable_types = old_variable_types;
		status.string_borrow_vars = old_string_borrow_vars;
		status.moved_string_vars = old_moved_string_vars;
		status.owned_string_vars = old_owned_string_vars;
		status.c_mv_owns_flags = old_mv_owns_flags;
		status.c_alias_owns_flags = old_alias_owns_flags;
		status.alias_decl_frames = old_alias_decl_frames;
		status.class_alias_vars = old_class_alias_vars;
		status.class_alias_source_map = old_class_alias_source_map;
		status.aliased_class_sources = old_aliased_class_sources;
		status.heap_strings = old_heap_strings;
		status.heap_string_fields = old_heap_string_fields;
		status.moved = old_moved;
		status.pending_mv_owns_sets = old_pending_mv_owns;
	}
	status.current_struct = old_current_struct;

	// Build functions to get and set the trait's fields
	// TODO: Maybe this would be better done with a map?
	for (let traitName of node.traits) {
		const trait = status.traits.find((n) => n.name === traitName) as TraitNode;
		for (let field of trait.fields) {
			// A generic trait's field type is an unresolved type param (e.g.
			// `T`); the conforming struct redeclares the field with the concrete
			// type, so prefer the struct's own field type for the accessor
			// signature. Falls back to the trait field for non-generic traits
			// whose conformer may inherit the field.
			const own_field = node.fields.find((nf) => nf.name === field.name);
			const field_type = own_field ? own_field.type : field.type;
			const field_is_trait = is_trait_field_type(field_type, status);
			const field_c_type = trait_field_c_type(field_type, status);
			const addr_signature = `void *addr_${node.name}_${field.name}(struct ${node.name} *self)`;
			status.headers += `${addr_signature};\n`;
			status.code += `${addr_signature} { return &self->${field.name}; }\n`;
			if (trait_field_has_flag(field_type, status)) {
				const has_signature = `void *hasaddr_${node.name}_${field.name}(struct ${node.name} *self)`;
				status.headers += `${has_signature};\n`;
				status.code += `${has_signature} { return &self->${field.name}_has; }\n`;
			}
			const get_signature = `${field_c_type} get_${node.name}_${field.name}(struct ${node.name} *self)`;
			status.headers += `${get_signature};\n`;
			status.code += `${get_signature} { return self->${field.name}; }\n`;
			const set_signature = `void set_${node.name}_${field.name}(struct ${node.name} *self, ${field_c_type} value)`;
			status.headers += `${set_signature};\n`;
			// A trait-declared `string` field on a CLASS or OWNING struct is
			// always heap-owned (the ctor strdup'd the seed; the destroy frees
			// it unconditionally), so the vtable setter — the trait-dispatched
			// write path — must mirror the concrete store: dup the incoming
			// value and reclaim the displaced one. A raw store would leave
			// rodata in the field, which the destroy then frees
			// (AUDIT-STALE-FREE), and leak the displaced heap value.
			if (field_is_trait) {
				// The field owns its handle: the trait-dispatched store
				// reclaims the displaced instance, like a concrete store.
				const f = `self->${field.name}`;
				status.code += `${set_signature} {\n`;
				status.code += `if (${f} && ${f} != value) { ${field_type.name}_destroy(${f}); free(${f}); }\n`;
				status.code += `${f} = value;\n}\n`;
			} else if (
				field_type.name === "string" &&
				!field_type.is_view &&
				!field_type.is_array &&
				(node.is_class || owns_strings_uniformly(node))
			) {
				status.code += `${set_signature} {\n`;
				status.code += `nomen_string _set = nomen_str_dup(value);\n`;
				status.code += `free(self->${field.name}.ptr);\n`;
				status.code += `self->${field.name} = _set;\n}\n`;
			} else if (is_inline_array_field(field_type)) {
				const f = `self->${field.name}`;
				status.code += `${set_signature} { memcpy(${f}, value, sizeof ${f}); }\n`;
			} else {
				status.code += `${set_signature} { self->${field.name} = value; }\n`;
			}
		}
	}
}

/**
 * A field's default value. A trait-typed field holds a boxed handle, so a
 * value-conformer default (`mv Speaker pet = Cat(1)`) is boxed onto the heap.
 */
function emit_field_default_c(field: DeclarationNode, status: BuildStatus): void {
	const value = field.value as BaseNode;
	if (is_trait_field_type(field.type, status)) {
		if (value.node_type === "value" && (value as ValueNode).value === "null") {
			status.code += "NULL";
			return;
		}
		if (try_emit_boxed_trait_arg_c(status, value, field.type.name)) return;
	}
	build_node(value, status);
}

/**
 * The fields a class's destroy must reclaim, INCLUDING trait-declared fields
 * the class does not override. A class's trait string defaults are strdup'd by
 * the constructor (always heap-owned), so the destroy must free them —
 * otherwise they leak. Value structs keep their own field list: their trait
 * string defaults are borrowed rodata and must NOT be freed.
 */
function class_destroy_fields(node: StructNode, status: BuildStatus): DeclarationNode[] {
	// B1 cutover: an OWNING struct's trait-declared string defaults are
	// uniformly heap too (the ctor strdup'd them) — include them.
	if ((!node.is_class && !owns_strings_uniformly(node)) || !node.traits.length) return node.fields;
	const extra: DeclarationNode[] = [];
	for (const trait_name of node.traits) {
		const trait = status.traits.find((t) => t.name === trait_name);
		if (!trait) continue;
		for (const f of trait.fields) {
			if (!node.fields.find((nf) => nf.name === f.name)) extra.push(f);
		}
	}
	return extra.length ? [...node.fields, ...extra] : node.fields;
}

/**
 * An owning value struct with a user `#destroy` gets `<Struct>_drop`: the
 * user body, then the field walk. `<Struct>_destroy` is the user body only
 * (scope exits inline the walk after it), so a caller that must destroy a
 * whole element by symbol (an `Array<Self>` slot, Array.set's `T_drop`)
 * calls this.
 */
export function needs_full_drop(node: StructNode, status: BuildStatus): boolean {
	return (
		!node.is_class &&
		!node.is_generic &&
		!!node.functions.find((f) => f.name === "#destroy") &&
		struct_needs_destroy(node, status)
	);
}

function build_full_drop(node: StructNode, status: BuildStatus) {
	const sig = `void ${node.name}_drop(struct ${node.name} *self)`;
	status.headers += `${sig};\n`;
	status.code += `${sig}\n{\n`;
	emit_struct_destroys(status, node, "(*self)");
	status.code += `}\n`;
}

function build_auto_destroy(node: StructNode, status: BuildStatus) {
	// While this walk is emitted, an `Array<Self>` element calls back into
	// it instead of inlining it again (emit_heap_array_field_free).
	const outermost = !DESTROYS_IN_PROGRESS.has(node.name);
	DESTROYS_IN_PROGRESS.add(node.name);
	try {
		build_auto_destroy_body(node, status);
	} finally {
		if (outermost) DESTROYS_IN_PROGRESS.delete(node.name);
	}
}

function build_auto_destroy_body(node: StructNode, status: BuildStatus) {
	const func_label = `${node.name}_destroy`;
	const sig = `void ${func_label}(struct ${node.name} *self)`;
	status.headers += `${sig};\n`;
	status.code += `${sig}\n{\n`;
	// STRUCT_PLAN_3 N3: a class instance's destroy invalidates every
	// WeakHandle slot holding it (generation bump).
	if (node.is_class) {
		ensure_weak_runtime(status);
		status.code += `__nomen_weak_invalidate(self);\n`;
	}
	for (const field of class_destroy_fields(node, status)) {
		if (process.env.NOMEN_DEBUG_DESTROY)
			console.error(
				"AUTODESTROY-FIELD:",
				node.name,
				field.name,
				field.type.name,
				"ref:",
				field.type.is_ref,
			);
		if (field.type.is_ref) continue;
		// A `view T` field is a non-mv borrow: freeing its pointer half
		// would be an invalid free (the storage is owned elsewhere).
		if (field.type.is_view) continue;
		// An enum-with-data field owns its ACTIVE case's payloads (case
		// construction strdups string args / transfers reference pointers,
		// and every enum-field store takes mv copies via <Enum>_copy).
		const field_enum =
			!field.type.is_array && !field.type.is_view
				? field.type.is_array
					? undefined
					: status.enums.find((e) => e.name === field.type.name && e.has_associated_data)
				: undefined;
		if (field_enum) {
			status.code += `${field_enum.name}_free_payloads(&self->${field.name});\n`;
			continue;
		}
		// A `string` field owns heap memory: for VALUE structs the Buffer
		// per-element destroy path frees slots strdup'd by store_T; for
		// CLASSES the field is always heap-owned (`_init` strdup's defaults,
		// assignments strdup non-heap RHS), so the destroy frees it too.
		if (field.type.name === "string" && !field.type.is_array && !field.type.is_view) {
			status.code += `free(self->${field.name}.ptr);\n`;
			continue;
		}
		// A dynamic `Array<T>` field owns its heap buffer (an mv struct
		// or class is its sole owner — a plain struct cannot hold one).
		if (field.type.storage_kind === "heap_array") {
			if (node.is_class || node.is_owning === true) {
				emit_heap_array_field_free(status, field.type, `self->${field.name}`);
			}
			continue;
		}
		// A fixed `string[N]` field owns each element (see
		// owned_fixed_string_array_length).
		const fixed_strings = owned_fixed_string_array_length(node, field.type);
		if (fixed_strings > 0) {
			emit_fixed_string_array_free(status, `self->${field.name}`, fixed_strings);
			continue;
		}
		// A func-typed field of a CLASS may hold a capturing closure (a heap
		// env + descriptor, `owned = 1`) — reclaim it with the same
		// free-if-owned arm a func-typed local uses. An OWNING VALUE-struct's
		// field keeps the arm here: this walk targets an INSTANCE (self —
		// never a borrow-copy local). The local-cleanup side gates on the
		// borrow-decl mark instead (build_auto_free).
		if (field.type.name === "func" && (node.is_class || node.is_owning === true)) {
			const f = `((struct nomen_closure *)self->${field.name})`;
			status.code += `if (${f} && ${f}->owned) { if (${f}->destroy_env) ${f}->destroy_env(${f}->env); free(${f}->env); free(${f}); }\n`;
			continue;
		}
		// A trait-typed field owns its boxed handle (B5): destroy through the
		// trait shim (the concrete type is only known at run time), then free.
		if (is_trait_field_type(field.type, status)) {
			const f = `self->${field.name}`;
			status.code += `if (${f}) { ${field.type.name}_destroy(${f}); free(${f}); }\n`;
			continue;
		}
		// Resolve the MONOMORPHIZED struct for a generic field type (e.g.
		// `Map<int,int>` → `Map_int_int`), so the destroy call matches the
		// actual field type — `Map_destroy` doesn't exist.
		const mono_name = mono_type_name(field.type);
		const field_struct = structs_named(status.structs, mono_name).find((s) => !s.is_simple_type);
		if (process.env.NOMEN_DEBUG_DESTROY)
			console.error(
				"AUTODESTROY-LOOKUP:",
				node.name,
				field.name,
				mono_name,
				"found:",
				!!field_struct,
				"nstructs:",
				status.structs.length,
			);
		if (!field_struct) continue;
		if (field.type.is_array && !field_struct.is_class) {
			// A fixed-size array FIELD of value-struct elements: destroy each
			// element in place. The scalar arms below would pass the ARRAY's
			// address (`&self->f`) to `<F>_destroy` — destroying element 0
			// only (and a C pointer-type mismatch). A `<T>_destroy` exists
			// whenever the element needs one (user `#destroy` or the
			// auto-generated B1/D3 reclaim, trait-declared fields included).
			const arr_len = field.type.length
				? parseInt((field.type.length as unknown as { value?: string }).value || "0")
				: 0;
			if (
				arr_len > 0 &&
				(field_struct.functions.find((f) => f.name === "#destroy") ||
					struct_needs_auto_destroy(field_struct, status))
			) {
				status.code += `for (long long _i = 0; _i < ${arr_len}; _i++) { ${field_struct.name}_destroy(&self->${field.name}[_i]); }\n`;
			}
			continue;
		}
		if (field_struct.is_class) {
			// Reclaim an owned class-typed field when either (a) its type has
			// a user-defined `#destroy` (so its observable side effects run, and
			// the instance is freshly owned, e.g. `Holder(mv Box(7))`), or
			// (b) the field is declared `mv` — then the field is the sole
			// owner of its instance (ownership transferred at assignment time in
			// build_assignment_node, which removes the source from
			// scoped_declarations). Recursively destroy + free so subtrees
			// deeper than one level are reclaimed (mirrors aarch64's
			// emit_field_destroys). Nullable fields may be null, so guard the
			// destroy/free with `if`. Non-`mv` class fields without a
			// `#destroy` frequently alias another owned variable and are left
			// to leak rather than risk a double-free.
			const field_has_destroy = !!field_struct.functions.find((f) => f.name === "#destroy");
			// STRUCT_PLAN_3 B5: on a `mv struct`, a class-typed field is
			// an OWNED slot by TYPE (transfer-on-store) — the `mv` spelling
			// is not required (and is in fact spelled `var`). On a class the
			// declaration still gates: only `mv` fields are owned.
			const field_is_owned = field.declaration === "mv" || node.is_owning === true;
			// A Box wrapper (the only class) is always malloc'd by its
			// constructor or clone, never the empty-string buffer or a
			// literal: the parenthesized `(free)` skips route_c_frees'
			// nomen_free checks. Audit builds keep `free(` for the wrapper.
			const free_fn = status.audit ? "free" : "(free)";
			if (field_has_destroy) {
				status.code += `if (self->${field.name}) {\n`;
				status.code += `${field_struct.name}_destroy(self->${field.name});\n`;
				status.code += `${free_fn}(self->${field.name});\n`;
				status.code += `}\n`;
			} else if (field_is_owned) {
				// Always null-guard: a Buffer slot's zeroed bytes (grow/move_T
				// memset) reach the per-element destroy, and a stale (transferred)
				// slot must not be re-reclaimed either. free(NULL) is a no-op; the
				// guard keeps Dog_destroy(0) from dereferencing.
				status.code += `if (self->${field.name}) {\n`;
				status.code += `${field_struct.name}_destroy(self->${field.name});\n`;
				status.code += `${free_fn}(self->${field.name});\n`;
				status.code += `}\n`;
			}
		} else if (field_struct.functions.find((f) => f.name === "#destroy")) {
			if (is_nullable_struct_type(field.type, status)) {
				status.code += `if (self->${field.name}_has) { ${field_struct.name}_destroy(&self->${field.name}); }\n`;
			} else {
				status.code += `${field_struct.name}_destroy(&self->${field.name});\n`;
			}
		} else if (
			struct_needs_destroy(field_struct, status) ||
			// A heap-instance tier's field is an OWNED slot (boxing transfers
			// the pointee's whole state — D2: destroy = destroy-pointee +
			// free), so the broader auto-destroy gate applies: a string-only
			// pointee (`Box<Item>` with `var string text`) must be reclaimed
			// even though a LOCAL of that type would not be (its strings may
			// be rodata borrows — the transferred bytes are not).
			(node.is_class && struct_needs_auto_destroy(field_struct, status))
		) {
			// A nested value struct whose mv fields (string, class, ...)
			// trigger an auto-generated destroy. Call it to recursively free
			// owned resources. A nullable struct field destroys only when its
			// companion `_has` flag is set (the null value's bytes are stale).
			if (is_nullable_struct_type(field.type, status)) {
				status.code += `if (self->${field.name}_has) { ${field_struct.name}_destroy(&self->${field.name}); }\n`;
			} else {
				status.code += `${field_struct.name}_destroy(&self->${field.name});\n`;
			}
		}
	}
	status.code += `}\n`;
}

function forward_decl_referenced_types(func: FunctionNode, status: BuildStatus) {
	const types_to_decl = new Set<string>();
	if (func.return_type.name) {
		const mono_name = mono_type_name(func.return_type);
		if (structs_named(status.structs, mono_name).find((s) => !s.is_simple_type)) {
			types_to_decl.add(mono_name);
		}
	}
	for (const param of func.params) {
		if (param.is_self_param) continue;
		if (structs_named(status.structs, param.type.name).find((s) => !s.is_simple_type)) {
			types_to_decl.add(param.type.name);
		}
	}
	for (const name of types_to_decl) {
		status.headers += `struct ${name};\n`;
	}
}

// A dynamic `Array<T>` field's literal default (`var string[] xs = ["a"]`),
// as an expression: a fresh heap `struct Array_<T>*` (header + inline data)
// holding the elements. String literals are copied in (build_array_values_node),
// so the field owns every slot and its destroy frees them all.
function emit_heap_array_literal(arr: ArrayValuesNode, type: Type, status: BuildStatus): void {
	if (type.elem) {
		// Rows: the slots are pointers to the rows' own buffers.
		const row = `struct Array_${type.name}*`;
		const size = `sizeof(struct Array_${type.name})`;
		status.code += `({ ${row} _hr = malloc(${size} + ${arr.values.length}L * sizeof(void*)); `;
		status.code += `_hr->_vt = 0; _hr->length = ${arr.values.length}L; `;
		arr.values.forEach((value, i) => {
			status.code += `((void**)((char *)_hr + ${size}))[${i}] = `;
			if (value.node_type === "array") {
				emit_heap_array_literal(value as ArrayValuesNode, type.elem!, status);
			} else build_node(value, status);
			status.code += `; `;
		});
		status.code += `_hr; })`;
		return;
	}
	const elem_name = type.name;
	const elem_c = heap_elem_c_type(elem_name, status);
	const header = `sizeof(struct Array_${elem_name})`;
	const count = arr.values.length;
	if (!arr.type?.name) arr.type = type;
	status.code += `({ struct Array_${elem_name}* _hl = malloc(${header} + ${count}L * sizeof(${elem_c})); `;
	status.code += `_hl->_vt = 0; _hl->length = ${count}L; `;
	if (count > 0) {
		status.code += `memcpy((char *)_hl + ${header}, (${elem_c}[])`;
		build_array_values_node(arr, status);
		status.code += `, ${count}L * sizeof(${elem_c})); `;
	}
	status.code += `_hl; })`;
}

// Seed a defaulted fixed-size array field (`dst`) from its default. An
// array literal stores element by element; a heap `Array` value
// (`Array.with(v, n)`) moves its elements out of the 16-byte-header buffer,
// which is then freed; any other fixed array value copies bytewise.
//
// An owned `string[N]` field (`owned_length` > 0) holds its own copy of every
// element: a borrowed element (a literal, a named string) is copied in, and a
// fixed-array value's elements are copied after the byte copy.
function emit_fixed_array_field_default(
	dst: string,
	value: BaseNode,
	status: BuildStatus,
	owned_length = 0,
): void {
	if (value.node_type === "array") {
		(value as unknown as { values: BaseNode[] }).values.forEach((v, i) => {
			const borrowed = owned_length > 0 && v.node_type === "value";
			status.code += `${dst}[${i}] = ${borrowed ? "nomen_str_dup(" : ""}`;
			build_node(v, status);
			status.code += `${borrowed ? ")" : ""};\n`;
		});
	} else if (value_is_heap_array(value)) {
		status.code += `{ void* _src = (void*)(`;
		build_node(value, status);
		status.code += `); memcpy(${dst}, (char*)_src + 16, sizeof(${dst})); free(_src); }\n`;
	} else {
		status.code += `memcpy(${dst}, `;
		build_node(value, status);
		status.code += `, sizeof(${dst}));\n`;
		emit_fixed_string_array_dup(dst, owned_length, status);
	}
}

// Give an owned `string[N]` field its own copy of each element it was
// byte-copied from (a no-op when `length` is 0).
function emit_fixed_string_array_dup(dst: string, length: number, status: BuildStatus): void {
	for (let i = 0; i < length; i++) {
		status.code += `${dst}[${i}] = nomen_str_dup(${dst}[${i}]);\n`;
	}
}

// Whether a field default evaluates to a heap `Array<T>` buffer rather than
// inline fixed-array storage: an array-returning call (`Array.with(v, n)`,
// a method call) — the same rule the declaration builder applies to
// `var int[4] b = Array.with(7, 4)` (is_heap_array_from_call).
function value_is_heap_array(value: BaseNode): boolean {
	if (value.node_type === "func_call") return true;
	return (
		value.node_type === "access" &&
		(value as unknown as { access: BaseNode }).access.node_type === "access_func"
	);
}
