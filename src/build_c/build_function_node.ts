import fs from "node:fs";

import { c_line_directive, c_line_reset } from "../build_common/debug_info.ts";
import { struct_needs_destroy } from "../build_common/destroy_analysis.ts";
import emission_label from "../build_common/emission_label.ts";
import { direct_string_fields } from "../build_common/has_string_fields.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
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
import scan_force_heap_strings from "../build_common/scan_force_heap_strings.ts";
import { moved_param_is_consumed } from "../build_common/scan_moved_param_consumed.ts";
import { ref_param_entry_dup_fields } from "../build_common/scan_ref_string_writes.ts";
import { param_is_string_transfer } from "../build_common/string_transfer.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { emit_c_trace } from "../build_common/trace.ts";
import { lower_function } from "../nir/from_ast.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import BitsetNode from "../nodes/BitsetNode.ts";
import type BlockNode from "../nodes/BlockNode.ts";
import { is_function_node, is_struct_node, is_trait_node } from "../nodes/check_node_type.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import EnumNode from "../nodes/EnumNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import StructNode from "../nodes/StructNode.ts";
import TraitNode from "../nodes/TraitNode.ts";
import { emit_daemon_exit_c } from "./build_async_block_node.ts";
import build_auto_free, { discard_string_field_records } from "./build_auto_free.ts";
import build_bitset_node from "./build_bitset_node.ts";
import build_block_node from "./build_block_node.ts";
import build_foreign from "./build_foreign.ts";
import { pointer_element_c_type } from "./build_index_node.ts";
import build_parameter_node from "./build_parameter_node.ts";
import build_struct_body from "./build_struct_body.ts";
import build_struct_node from "./build_struct_node.ts";
import build_trait_node from "./build_trait_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { c_nir_emission_enabled } from "./emit_nir.ts";
import array_struct_name from "./utils/array_struct.ts";
import c_function_name, { emit_library_code } from "./utils/c_function_name.ts";
import { enter_c_scope, leave_c_scope } from "./utils/c_scope.ts";
import c_type from "./utils/c_type.ts";
import { emit_closure_env_type } from "./utils/closure_env.ts";
import { begin_code_scratch, end_code_scratch } from "./utils/code_scratch.ts";
import emit_enum_in_order, { emit_enum_deps_for_struct } from "./utils/emit_enum_in_order.ts";
import mark_unused_params from "./utils/mark_unused_params.ts";
import mv_owns_flag_decl from "./utils/mv_owns_flag.ts";
import { begin_ref_string_entries } from "./utils/ref_string_args.ts";
import scan_borrow_only_strings from "./utils/scan_borrow_only_strings.ts";
import { emit_string_global_frees } from "./utils/string_global.ts";
import { global_moved_flags } from "./utils/struct_global.ts";

/**
 * True when control cannot reach the end of `statements` — the last statement
 * is a `return`, or an `if`/`else` whose every arm itself definitely returns.
 * Used to suppress the fall-through auto-free: when no path falls through, the
 * epilogue reclaim is unreachable text after the last `return`.
 */
export function statements_definitely_return(statements?: BaseNode[]): boolean {
	if (!statements?.length) return false;
	const last = statements[statements.length - 1];
	if (last.node_type === "return") return true;
	if (last.node_type === "block") {
		// A bare nested block is sequential: its tail statement decides.
		return statements_definitely_return(
			(last as import("../nodes/NestedBlockNode.ts").default).statements,
		);
	}
	if (last.node_type === "if") {
		const branch = last as unknown as {
			if_branch?: { statements?: BaseNode[] };
			else_branch?: { statements?: BaseNode[] };
		};
		return (
			!!branch.if_branch &&
			!!branch.else_branch &&
			statements_definitely_return(branch.if_branch.statements) &&
			statements_definitely_return(branch.else_branch.statements)
		);
	}
	return false;
}

export default function build_function_node(node: FunctionNode, status: BuildStatus) {
	emit_library_code(node.is_library, () => emit_function_node(node, status));
}

function emit_function_node(node: FunctionNode, status: BuildStatus) {
	if (node.is_generic) return;
	if (node.body_skipped) {
		(status.skipped_labels ??= []).push(c_function_name(emission_label(node)));
		return;
	}
	if (node.is_foreign) {
		build_foreign(node, status);
		return;
	}

	const old_scoped_declarations = status.scoped_declarations;
	status.scoped_declarations = enter_c_scope(status);
	const old_deferred_frees = status.deferred_frees;
	status.deferred_frees = [];
	// Class-alias bookkeeping is per-function: every flag/alias map is keyed
	// by bare variable NAME, so entries from a previously built function would
	// be picked up by an unrelated same-named variable in this one — e.g. a
	// borrow `const Token t = toks.at(i)` in one function makes a later
	// function's `var Tester t = Tester()` emit its scope-exit destroy guarded
	// by a `_alias_owns_t` flag that was never declared in main's scope
	// (undeclared-identifier compile error). Variables cannot be shared across
	// functions, so none of these maps may outlive one.
	const old_alias_owns_flags = status.c_alias_owns_flags;
	status.c_alias_owns_flags = new Map();
	const old_mv_owns_flags = status.c_mv_owns_flags;
	status.c_mv_owns_flags = global_moved_flags(status, node.is_library);
	const old_alias_decl_frames = status.alias_decl_frames;
	status.alias_decl_frames = new Map();
	const old_class_alias_vars = status.class_alias_vars;
	status.class_alias_vars = new Set();
	const old_class_alias_source_map = status.class_alias_source_map;
	status.class_alias_source_map = new Map();
	const old_aliased_class_sources = status.aliased_class_sources;
	status.aliased_class_sources = new Set();
	// String-ownership sets are also name-keyed: `string_borrow_vars` recorded
	// for a borrow-only local in one function (e.g. `const string da =
	// unit.text`) would suppress the scope-exit free of an unrelated OWNED
	// `da` in a later function — a leak the --audit runtime surfaces.
	// Same reasoning as the alias maps: variables cannot be shared across
	// functions, so none of these may outlive one.
	const old_string_borrow_vars = status.string_borrow_vars;
	status.string_borrow_vars = new Set();
	const old_moved_string_vars = status.moved_string_vars;
	status.moved_string_vars = new Set();
	const old_heap_strings = status.heap_strings;
	status.heap_strings = new Set();
	const old_owned_string_vars = status.owned_string_vars;
	status.owned_string_vars = new Set();
	// Name-keyed too: an owned string join `m` in one function made a later
	// function's all-literal `m` look owned, and its scope exit freed a literal.
	const old_string_join_owned_vars = status.string_join_owned_vars;
	status.string_join_owned_vars = new Set();
	// heap_string_fields is name-keyed too ("var.field"): a record a callee
	// added for its `ref` param would leak into a LATER function's build — a
	// same-named local of an unrelated struct would free a field holding
	// rodata at its scope exit (invalid free). Records cross the call
	// boundary only deliberately, via the call-site ref-param write transfer
	// (scan_ref_param_string_field_writes).
	const old_heap_string_fields = status.heap_string_fields;
	status.heap_string_fields = undefined;
	// Array-ownership sets are name-keyed function-local marks like the
	// string sets above: an `arr` registered as a heap array (or with a
	// stack length) in one function must not leak into a later function
	// declaring an unrelated same-named array — the call-site wrap and the
	// scope-exit free would both miscompile it. (Mirrors the aarch64
	// backend, which already resets heap_array_vars per function.)
	const old_heap_array_vars = status.heap_array_vars;
	status.heap_array_vars = undefined;
	const old_stack_array_lengths = status.stack_array_lengths;
	status.stack_array_lengths = undefined;
	const old_stack_array_vars = status.stack_array_vars;
	status.stack_array_vars = undefined;
	const old_moved = status.moved;
	status.moved = new Set();
	const old_pending_mv_owns = status.pending_mv_owns_sets;
	status.pending_mv_owns_sets = undefined;
	const old_moved_heap_arrays = status.c_moved_heap_arrays;
	status.c_moved_heap_arrays = undefined;
	const old_owned_array_params = status.owned_array_params;
	status.owned_array_params = undefined;
	const old_borrow_only = status.c_borrow_only_strings;
	status.c_borrow_only_strings = scan_borrow_only_strings(node);
	// Shared with the aarch64 backend: string vars that receive a heap value
	// somewhere in the body must own heap on EVERY path (their literal/borrow
	// initializer is strdup'd, and borrow receptions are strdup'd), so the
	// reassign/scope-exit frees are always valid.
	const old_force_heap = status.force_heap_strings;
	status.force_heap_strings = scan_force_heap_strings(
		node.statements ?? [],
		status.structs,
		node.params,
	);

	// Emit nested struct/function definitions at file scope before the function
	// signature, so the generated C code is valid (no nested function defs).
	// Buffer the output so it appears before this function, not inside it.
	const nested_buf_code = status.code;
	const nested_buf_headers = status.headers;
	status.code = "";
	status.headers = "";
	emit_nested_declarations(node, status);
	const nested_code = status.code;
	const nested_headers = status.headers;
	status.code = nested_buf_code;
	status.headers = nested_buf_headers;
	status.headers += nested_headers;
	status.code += nested_code;

	// TODO: Only if top-level
	status.headers += `// Func ${node.name}\n`;
	status.code += `// Func ${node.name}\n`;
	status.code += c_line_directive(status.debug, node.start);
	if (process.env.NOMEN_FUNC_DEBUG)
		fs.appendFileSync(
			process.env.NOMEN_FUNC_DEBUG,
			JSON.stringify({
				at: 1,
				name: node.name,
				len: status.code.length,
				tail: status.code.slice(-30),
			}) + "\n",
		);

	// The process ENTRY is the TOP-LEVEL `main` only. The checker assigns
	// `label_name` to every function declared inside another body, so a
	// nested `pub func main` (the parse_with_imports harness wrapping a
	// pasted full program) is an ORDINARY function under its uniquified
	// label. Keying every `main` as the entry emitted `int main()` twice —
	// clang rejects the redefinition — and hung the process-exit epilogue
	// (audit check, fiber drain, `return 0`) on a function that never owns
	// the process. Mirrors the aarch64 backend's is_entry_main.
	const is_entry_main = node.name.toLocaleLowerCase() === "main" && !node.label_name;

	const is_main_with_init =
		is_entry_main && node.params.length > 0 && node.params[0].type.name === "Init";

	// A raw-only body written against the fat nomen_string ABI (see
	// docs/MEMORY.md): the function emits with its REAL fat signature —
	// strings are `nomen_string` values, C's `char*` is an explicit
	// `.ptr`. There is no thin ABI and no adapter at this boundary.
	// The signature builds into a scratch buffer so its text can be copied
	// to the header without a substring of (and a full-rope flatten of) the
	// accumulated code — see code_scratch.ts.
	const saved_sig = begin_code_scratch(status);
	if (process.env.NOMEN_FUNC_DEBUG)
		fs.appendFileSync(
			process.env.NOMEN_FUNC_DEBUG,
			JSON.stringify({
				at: 2,
				name: node.name,
				len: status.code.length,
				tail: status.code.slice(-30),
			}) + "\n",
		);
	if (is_main_with_init) {
		status.code += `int main(int argc, char **argv)`;
	} else if (is_entry_main) {
		status.code += `int main(`;
	} else {
		if (status.local_functions && !node.is_library) {
			status.code += `NOMEN_LOCAL `;
			status.local_functions_used = true;
		}
		if (node.return_type.name) {
			if (node.return_type.is_pointer) {
				// A `ptr T` return is a bare machine word (`T*`).
				status.code += `${pointer_element_c_type(node.return_type, status)}* `;
			} else if (node.return_type.is_array) {
				// Arrays can't be returned by value in C. Return a pointer to
				// the Array_<T> header struct (heap-allocated by build_return_node
				// when the local stack array is copied to the heap at return).
				status.code += `struct Array_${node.return_type.name}* `;
			} else if (node.return_type.is_view) {
				// A `view T` return is the universal non-mv (ptr, len)
				// slice, returned by value.
				status.code += `nomen_view `;
			} else {
				// Monomorphize generic return types: `List<int>` → `List_int`.
				// The type_args are already present on node.return_type from the
				// check pass; fold them into the C name so the signature matches
				// the specialized struct definition.
				const mono_return_name = mono_type_name(node.return_type);
				// TODO: Set is_struct / is_trait on type when checking
				const return_is_class = !!structs_named(status.structs, mono_return_name).find(
					(s) => s.is_class,
				);
				if (
					structs_named(status.structs, mono_return_name).find((s) => !s.is_simple_type) ||
					structs_named(status.structs, node.return_type.name).find((s) => !s.is_simple_type) ||
					status.traits.find((t) => t.name === node.return_type.name)
				) {
					// Struct/trait return uses the `struct Tag` form (the tag is
					// never mangled, only the typedef is); emit the plain name
					// rather than `struct ` + c_type (which would mangle the tag
					// on GUI builds).
					status.code += `struct ${mono_return_name}`;
				} else {
					status.code += `${c_type(mono_return_name)}`;
				}
				if (return_is_class) {
					status.code += `*`;
				}
				status.code += ` `;
				if (status.traits.find((t) => t.name === node.return_type.name)) {
					status.code += `*`;
				}
			}
		} else {
			status.code += `void `;
		}
		status.code += `${c_function_name(emission_label(node))}(`;
	}
	if (!is_main_with_init) {
		let first_param = true;
		// A closure target (an unnamed lambda — CLOSURE.md) carries
		// the hidden env parameter: `Ret name(void *_nomen_env, Args...)`.
		// Capture-free in Phase 1, so the body never reads it.
		if ((node as unknown as { is_closure?: boolean }).is_closure) {
			status.code += `void *_nomen_env`;
			first_param = false;
		}
		for (let i = 0; i < node.params.length; i++) {
			if (!first_param) {
				status.code += ", ";
			}
			first_param = false;
			if (node.params[i].is_variadic) {
				status.code += `long long _${node.params[i].name}_len, `;
			}
			build_parameter_node(node.params[i], status);
			// A nullable struct value parameter (`T? p`, T a non-class struct)
			// or nullable scalar parameter (`int? p`) is lowered as TWO C
			// parameters: the value (built above) plus a sibling
			// `unsigned char <name>_has` flag the caller forwards alongside.
			// The body reads the flag through the param name directly
			// (build_nullable_has emits `<name>_has`).
			if (
				(is_nullable_struct_type(node.params[i].type, status) ||
					is_nullable_scalar_type(node.params[i].type, status)) &&
				!node.params[i].is_self_param
			) {
				status.code += `, unsigned char ${has_flag_name(c_function_name(node.params[i].name))}`;
			}
		}
		// A nullable RETURN type (`func f(...) out T?`, T a struct or scalar)
		// adds a hidden `unsigned char *_ret_has` out-parameter after the
		// regular params: the callee writes 0 (null) or 1 (value) so the
		// caller can materialise both the value and its companion flag (C
		// can't return both as a single by-value result).
		if (
			is_nullable_struct_type(node.return_type, status) ||
			is_nullable_scalar_type(node.return_type, status) ||
			is_nullable_enum_with_data(node.return_type, status)
		) {
			if (!first_param) status.code += ", ";
			status.code += `unsigned char *_ret_has`;
		}
		status.code += `)`;
	}

	// TODO: Only if top-level
	const signature = end_code_scratch(status, saved_sig);
	if (process.env.NOMEN_FUNC_DEBUG)
		fs.appendFileSync(
			process.env.NOMEN_FUNC_DEBUG,
			JSON.stringify({
				at: 3,
				name: node.name,
				len: status.code.length,
				tail: status.code.slice(-30),
			}) + "\n",
		);
	status.code += signature;
	status.headers += `${signature};\n\n`;

	status.code += `\n{\n`;
	const before_body = begin_code_scratch(status);
	emit_c_trace(status, emission_label(node), node.name, node.is_library);

	// D3 transfer: a `mv string` parameter OWNS its buffer — declare its
	// runtime owns-flag up front. The auto-free at exit frees the pair only
	// when the flag is still 0 (a consuming `field = mv p` store or a
	// forwarded `mv` argument sets it; a CONDITIONAL consumption keeps the
	// not-taken paths reclaiming). Registration (the scoped declaration +
	// heap_strings seed) runs in the param walk below.
	for (const p of node.params) {
		if (param_is_string_transfer(node, p)) {
			status.code += mv_owns_flag_decl(`_mv_owns_${c_function_name(p.name)}`);
		}
	}

	// A capturing lambda (CLOSURE.md Phase 2): unpack the hidden env
	// parameter and activate the capture-name rewrite for the body. The
	// prologue and the saved/restored map mirror the other per-function state
	// below.
	const old_closure_env = status.closure_env;
	if ((node as unknown as { is_closure?: boolean }).is_closure && node.captures?.length) {
		const env_name = emit_closure_env_type(node, status);
		status.code += `struct ${env_name} *_env = (struct ${env_name} *)_nomen_env;\n`;
		status.closure_env = new Map();
		for (const cap of node.captures) {
			const field = `_env->${c_function_name(cap.name)}`;
			const elem = structs_named(status.structs, cap.type.name).find(
				(s) => !s.is_simple_type && !s.is_class,
			);
			// A value struct's env field is a pointer (see c_env_field_type);
			// `(*field)` reads it as the struct value/address everywhere.
			status.closure_env.set(cap.name, elem ? `(*${field})` : field);
		}
	} else {
		status.closure_env = undefined;
	}

	if (is_main_with_init) {
		const pname = c_function_name(node.params[0].name);
		status.code += `struct Init _nomen_init_data;\n`;
		status.code += `struct Init *${pname} = &_nomen_init_data;\n`;
		status.code += `${pname}->_vt = 0;\n`;
		status.code += `${pname}->argc = argc;\n`;
		// `Init.argv` holds every argument in an Array<string> in main's own
		// frame, which outlives every use, so nothing has to free it.
		// The entries are thin char*: measure each once, here.
		status.code += `long long _nomen_argv[(sizeof(struct Array_string) + argc * sizeof(nomen_string)) / 8];\n`;
		status.code += `${pname}->argv = (struct Array_string *)_nomen_argv;\n`;
		status.code += `memset(_nomen_argv, 0, sizeof(struct Array_string));\n`;
		status.code += `*(long long *)&${pname}->argv->length = argc;\n`;
		status.code += `nomen_string *_nomen_argv_data = (nomen_string *)((char *)_nomen_argv + sizeof(struct Array_string));\n`;
		status.code += `for (int _nomen_i = 0; _nomen_i < argc; _nomen_i++) _nomen_argv_data[_nomen_i] = (nomen_string){ argv[_nomen_i], (long long)strlen(argv[_nomen_i]) };\n`;
		// `Init.args` is the first 16. Slots past argc read as "" (a
		// `for s of init.args` walks all 16).
		status.code += `for (int _nomen_i = 0; _nomen_i < 16; _nomen_i++) ${pname}->args[_nomen_i] = _nomen_i < argc ? _nomen_argv_data[_nomen_i] : (nomen_string){ "", 0 };\n`;
		status.code += `${pname}->is_tty = isatty(1);\n`;
	}

	const old_ref_params = status.function_ref_params;
	status.function_ref_params = new Set<string>();
	// ref_local_vars is per-body like function_ref_params: a `ref` local in
	// one function must not turn a LATER function's same-named plain local's
	// reassignment into a pointer repoint (`n = &f(x)` — the C-backend
	// JsonTree receipt: a library `ref JsonNode n` leaked into main's `n`).
	const old_ref_locals = status.ref_local_vars;
	status.ref_local_vars = new Set<string>();
	const old_slot_locals = status.ref_slot_vars;
	status.ref_slot_vars = new Set<string>();
	const old_class_vars = status.class_vars;
	// Seed with root-scope trait handles: they are pointer storage visible
	// from every function, but class_vars is per-body (BUGS.md #5).
	status.class_vars = new Set<string>(status.trait_class_globals?.keys() ?? []);
	const old_ref_class_params = status.ref_class_params;
	status.ref_class_params = new Set<string>();
	const old_ref_class_param_types = status.ref_class_param_types;
	status.ref_class_param_types = new Map();
	const old_ref_trait_params = status.ref_trait_params;
	status.ref_trait_params = new Set<string>();
	const old_ref_trait_param_types = status.ref_trait_param_types;
	status.ref_trait_param_types = new Map();
	const old_variadic_params = status.function_variadic_params;
	status.function_variadic_params = new Set<string>();
	const old_view_params = status.function_view_params;
	status.function_view_params = new Set<string>();
	const old_return_type = status.function_return_type;
	status.function_return_type = node.return_type;
	// variable_types is a per-body NAME→Type map used to recover view-ness and
	// container-ness of bare identifiers. Scope it to THIS body: a flat map
	// shared across function builds let a previous function's param/local
	// (`view string v` in some library method, say) answer this body's name
	// lookup and mis-type a same-named scalar (`v.to_string()` on an `int v`
	// emitted a nomen_view load of a long). Params and locals register into
	// the fresh map below; the outer map returns on the way out.
	const old_variable_types = status.variable_types;
	status.variable_types = new Map();
	const old_nullable_ret_has = status.nullable_ret_has_param;
	if (
		is_nullable_struct_type(node.return_type, status) ||
		is_nullable_scalar_type(node.return_type, status) ||
		is_nullable_enum_with_data(node.return_type, status)
	) {
		status.nullable_ret_has_param = "_ret_has";
	} else {
		status.nullable_ret_has_param = undefined;
	}
	const old_function_name = status.current_function_name;
	status.current_function_name = emission_label(node);
	const old_entry_main_body = status.entry_main_body;
	status.entry_main_body = is_entry_main;
	// The nursery_stack depth at body-entry: a `return` inside this body may
	// only route through enclosing async nurseries at or above this depth
	// (ids below belong to an OUTER function's frame — e.g. this is a lambda
	// defined inside an `async { }` block, whose stack id leaks into this
	// build for lexical spawn captures).
	status.function_nursery_depth = status.nursery_stack?.length ?? 0;
	const old_current_function = status.current_function;
	status.current_function = node;
	for (let param of node.params) {
		if (param.is_variadic) {
			status.function_variadic_params.add(param.name);
			// A `mv ...T` pack of owning value structs: the callee owns each
			// element (the caller marked every donor moved), so reclaim them
			// at exit unless the body lets the pack or an element escape.
			const elem_struct =
				moved_variadic_elem_struct(node, param, status) ??
				moved_variadic_elem_trait(node, param, status);
			if (elem_struct) {
				const decl = new DeclarationNode(param.start, "private", "mv", param.name, param.type);
				decl.moved_variadic_param = true;
				status.scoped_declarations.push(decl);
			}
		}
		// A `view T` param lowers to a by-value nomen_view — record its name
		// so call sites / declarations inside this body recognize bare uses
		// as view VALUES (no owned→view re-wrap).
		if (param.type.is_view && !param.is_self_param) {
			status.function_view_params.add(param.name);
		}
		// An `Array<T>` parameter lowers to `struct Array_<T>*` when the mono
		// struct exists (see build_parameter_node). Register it in
		// `heap_array_vars` so the access/value/for-loop paths treat it as a
		// struct pointer with a length header (dispatching `.length`/`.at`/
		// `.set` to the monomorphized `Array_<T>` methods), exactly like a
		// heap-allocated local from `Array.with(...)`. When the struct does
		// NOT exist (raw iteration only), the param stays a raw pointer and is
		// not registered here. Params are not in scoped_declarations, so
		// build_auto_free will not free them (the caller owns the buffer) —
		// this purely steers access dispatch. Mirrors the aarch64 backend.
		const param_arr_struct = !param.is_variadic ? array_struct_name(param.type, status) : undefined;
		if (param_arr_struct) {
			if (!status.heap_array_vars) status.heap_array_vars = new Set();
			status.heap_array_vars.add(param.name);
			if (param.type?.name) {
				if (!status.variable_types) status.variable_types = new Map();
				status.variable_types.set(param.name, param.type);
			}
			// A `mv Array<T>` param: the caller handed its buffer over (and
			// cleared its own slot), so the callee owns it like a local — the
			// scope-exit free reclaims it unless a move out (a field store, a
			// forwarded `mv`) cleared the param first.
			if (
				param.is_moved &&
				!param.is_self_param &&
				!param.type.is_ref &&
				!param.type.is_view &&
				param.type.storage_kind === "heap_array" &&
				!is_entry_main
			) {
				status.heap_array_vars.add(param.name);
				status.scoped_declarations.push(
					new DeclarationNode(param.start, "private", "var", param.name, param.type),
				);
				if (!status.owned_array_params) status.owned_array_params = new Map();
				status.owned_array_params.set(param.name, param.type);
			}
		}
		// A `view T` param is a by-value (ptr, len) nomen_view whatever its
		// element type is — never a struct/trait pointer.
		const param_struct = param.type.is_view
			? undefined
			: structs_named(status.structs, param.type.name).at(0);
		const param_trait = param.type.is_view
			? undefined
			: status.traits.find((t) => t.name === param.type.name);
		// D3 transfer: a `mv string` param OWNS its buffer — register it like a
		// heap `var string` local so the scope-exit auto-free reclaims it
		// (guarded on the `_mv_owns_` flag declared in the prologue above): a
		// consuming `field = mv p` store or a forwarded `mv p` argument sets
		// the flag, a conditional consumption keeps the not-taken paths
		// freeing. Plain string params are not pointer params, so this runs
		// at the loop top rather than inside the pointer branch.
		if (param_is_string_transfer(node, param) && !is_entry_main) {
			const decl = new DeclarationNode(param.start, "private", "var", param.name, param.type);
			status.scoped_declarations.push(decl);
			if (!status.heap_strings) status.heap_strings = new Set();
			status.heap_strings.add(param.name);
			if (!status.c_mv_owns_flags) status.c_mv_owns_flags = new Map();
			status.c_mv_owns_flags.set(param.name, `_mv_owns_${c_function_name(param.name)}`);
		}
		// `function_ref_params` tracks params that are emitted as pointers in
		// the C signature (so uses must dereference, and the address is the
		// param itself when forwarding). Only struct/trait/self/ref params and
		// non-simple `var` params are pointers; a `var int x` is by-value.
		// Variadic params are arrays (passed as `T *name` — pointer to first
		// element), not pointers to a single struct, so they must NOT be in
		// function_ref_params (no `*name` dereference at use sites).
		// Class params go to `class_vars` instead — they're pointers but must
		// NOT be dereferenced at value-use sites (the pointer IS the value).
		const is_pointer_param =
			!param.is_variadic &&
			(param.is_self_param ||
				(param_struct && !param_struct.is_simple_type) ||
				param_trait ||
				param.is_ref ||
				param.type.is_ref ||
				(param.declaration === "var" && param_struct && !param_struct.is_simple_type));
		if (is_pointer_param) {
			if (param_struct?.is_class) {
				status.class_vars.add(param.name);
				// A `ref` class param is emitted as a double pointer
				// (`struct T **`). Track it so use sites dereference once
				// (`(*name)`) and reassignments write back through it.
				if ((param.is_ref || param.type.is_ref) && !param.is_self_param) {
					status.ref_class_params.add(param.name);
					status.ref_class_param_types!.set(param.name, param.type);
				}
			} else {
				// A `ref` trait param is a pointer to the caller's HANDLE slot
				// (`void **` — a trait local stores a boxed handle): the call
				// site passes `&slot` and reassignments box a new conformer
				// and swap the handle through the slot. Still registered in
				// function_ref_params, whose `*name` value-deref IS the
				// handle; receiver sites check ref_trait_params to deref to
				// the instance and the assignment path writes through.
				if (
					param_trait &&
					(param.is_ref || param.type.is_ref) &&
					!param.is_self_param &&
					param.type.name
				) {
					status.ref_trait_params.add(param.name);
					status.ref_trait_param_types!.set(param.name, param.type);
				}
				// An `Array<T>` struct param is already registered in
				// `heap_array_vars` above and lowers to a single
				// `struct Array_<T>*` (mutation via `.set` is in place, no
				// write-back). It must NOT also be in `function_ref_params`,
				// which would make every use emit `*name` (dereferencing the
				// struct pointer to a by-value struct).
				if (!status.heap_array_vars?.has(param.name)) {
					status.function_ref_params.add(param.name);
				}
			}
			// A `mv` class param transfers ownership to the callee. Register
			// it as a scoped declaration so build_auto_free destroys+frees it
			// at function exit — unless the body further moves it out (the mv
			// param handling in build_function_call_node splices it), or it is
			// returned (handled in build_return_node). Mirrors aarch64's
			// moved_param_save_slots cleanup. A `mv` TRAIT param is the same
			// ownership transfer of a heap instance; its declaration carries
			// `trait_class_trait` so auto_free reclaims through the trait's
			// `<Trait>_destroy` shim (the concrete type varies).
			// (An `Array<T>` param's element type is not the param's own: its
			// teardown is the owned-array registration above.)
			const moved_owning_param = !param.type.is_array && (param_struct?.is_class || !!param_trait);
			if (
				param.is_moved &&
				moved_owning_param &&
				!is_entry_main &&
				!moved_param_is_consumed(
					node,
					param.name,
					param_struct?.name ?? (param_trait ? param.type.name : undefined),
					status.structs,
					status.traits,
				)
			) {
				const decl = new DeclarationNode(param.start, "private", "mv", param.name, param.type);
				if (param_trait && !param_struct?.is_class) decl.trait_class_trait = param.type.name;
				status.scoped_declarations.push(decl);
			}
			// A `mv` param of a mv VALUE-struct type (a container struct
			// like `Box`): the caller passed its storage BY ADDRESS and marked
			// it moved, so the callee owns the CONTENTS but not the storage.
			// Register a scoped destroy: at exit the fields' owned resources
			// (a displaced container slab, slot strings, nested mv fields)
			// are reclaimed at `(*param)` — the storage itself is never freed
			// here. Skipped when the body forwards the param (the shared
			// consumed-scan) — mirrors the aarch64 moved-param teardown.
			// A generic container param (`mv List<string>`) names the template;
			// its teardown is the instantiation's (`List_string_destroy`).
			const torn_struct =
				param_struct?.is_generic && param.type.type_args?.length
					? structs_named(status.structs, mono_type_name(param.type)).at(0)
					: param_struct;
			if (
				param.is_moved &&
				!moved_owning_param &&
				!param.type.is_array &&
				torn_struct &&
				!torn_struct.is_class &&
				!torn_struct.is_generic &&
				!param.type.is_nullable &&
				!is_entry_main &&
				// B1 full cutover: a string-only DECLARED-mv struct has no
				// `struct_needs_destroy` footprint (the gate excludes strings)
				// — but the transfer row makes the callee the field owner, so
				// the teardown must fire for it too (seeded records free the
				// string fields through the param pointer at exit).
				(struct_needs_destroy(torn_struct, status) ||
					(torn_struct.is_owning && direct_string_fields(torn_struct).length > 0)) &&
				!moved_param_is_consumed(node, param.name, torn_struct.name, status.structs, status.traits)
			) {
				const decl = new DeclarationNode(param.start, "private", "mv", param.name, param.type);
				decl.moved_value_struct_param = true;
				// The record-free loop emits the recorded heap string fields
				// through the param POINTER (`->`).
				decl.string_fields_via_pointer = true;
				status.scoped_declarations.push(decl);
				// Seed the transferred fields' records so (a) body writes see
				// old_was_heap and reclaim displaced buffers, and (b) the
				// record-free loop releases the surviving fields at exit.
				// Mirrors the pbv block's gate: a struct whose destroy walk
				// fires (user `#destroy`, mv fields) reclaims everything
				// itself — seeding here would double-free the strings.
				if (!struct_needs_destroy(torn_struct, status)) {
					if (!status.heap_string_fields) status.heap_string_fields = new Set();
					for (const field of direct_string_fields(torn_struct)) {
						status.heap_string_fields.add(`${param.name}.${field.name}`);
					}
				}
			}
			// OWNED value-struct parameter (pass-by-value): the caller
			// materialized a uniformly heap-owned copy (string fields
			// strdup'd at the call boundary — see the owned_value_param
			// materialization in build_function_call_node). Seed the param's
			// string-field records so (a) field writes inside the body see
			// old_was_heap and reclaim displaced buffers, and (b) scope exit
			// frees the surviving fields. The param is a POINTER to the
			// caller-side shell, so the record-free emits `->` and the shell
			// itself is freed after the fields. String-only structs only:
			// structs with class/nested-mv fields keep by-address
			// aliasing (their non-string members alias by design and a
			// wholesale destroy would reclaim the caller's instances).
			//
			// A `mv`-declared param of the same shape seeds TOO — the
			// TRANSFER row: the argument's string ownership moved into the
			// callee (callers stamped move_owned_param_indices drop their
			// records instead of freeing). The param pointer is the CALLER's
			// variable in that case, so owned_heap_shell stays off: the
			// fields are freed, the storage is not.
			const is_free_function =
				(!node.scope || node.scope.node_type === "root" || node.scope.node_type === "func") &&
				// Structural method check (mono clones can have unset scope):
				// a self param means the receiver rides by address.
				!node.params.some((p) => p.is_self_param);
			const fn_name = node.name;
			const fn_label = emission_label(node);
			const owned_value_struct =
				is_free_function &&
				!node.address_escaped &&
				!param.is_self_param &&
				!param.is_variadic &&
				!param.type.is_ref &&
				!param.type.is_nullable &&
				!param.type.is_view &&
				!param.type.is_array &&
				param.type.name
					? structs_named(status.structs, param.type.name).find(
							(st) => !st.is_simple_type && !st.is_class,
						)
					: undefined;
			if (
				owned_value_struct &&
				!(owned_value_struct.traits ?? []).length &&
				direct_string_fields(owned_value_struct).length > 0 &&
				!struct_needs_destroy(owned_value_struct, status) &&
				// B1 full cutover: a DECLARED `mv struct` is never pbv —
				// bare params are read-only const borrows (the check side's
				// stamp requires !is_owning_struct_type_requiring_move; the
				// callee gate must agree or it frees the caller's storage).
				!owned_value_struct.is_owning &&
				(status.normalized_struct_returners?.has(fn_name) ||
					status.normalized_struct_returners?.has(fn_label)) &&
				!status.func_address_taken?.has(fn_name) &&
				!status.func_address_taken?.has(fn_label)
			) {
				const decl = new DeclarationNode(param.start, "private", "var", param.name, param.type);
				decl.string_fields_via_pointer = true;
				// Transfer params point at the caller's storage — free the
				// fields, never the shell. Only a materialized pbv shell is
				// callee-owned heap memory.
				decl.owned_heap_shell = !param.is_moved;
				status.scoped_declarations.push(decl);
				if (!status.heap_string_fields) status.heap_string_fields = new Set();
				for (const field of direct_string_fields(owned_value_struct)) {
					status.heap_string_fields.add(`${param.name}.${field.name}`);
				}
			}
		}
	}

	// NIR-driven emission (canonical-IR stage 2, C backend): ONE canonical
	// lowering per function. The ctx is published for EVERY function body —
	// the whole-function AST fallback is retired; build_block_node's
	// statement loop dispatches through emit_stmt_from_nir. Restored after
	// the body so a nested function build (which installs its own cursor)
	// hands ours back.
	const nir = node.statements?.length ? lower_function(node) : undefined;
	if (nir && nir.unknown_kinds.size > 0) {
		// Lowering is total over the checked AST — a residual kind is a
		// compiler bug, not user error. Fail loudly instead of silently
		// re-walking the AST (the whole-function fallback is retired).
		throw new Error(
			`NIR lowering gap in ${node.name || status.current_function_name || "<func>"}: ${[
				...nir.unknown_kinds,
			].join(", ")}`,
		);
	}
	const old_nir_ctx = status.nir_emit_ctx;
	status.nir_emit_ctx =
		nir && c_nir_emission_enabled() ? { stmts: nir.body, ast: node.statements } : undefined;

	// Entry-dup the ref-param string fields the body stores through
	// CONDITIONALLY (ref_param_entry_dup_fields): `p.f = strdup(p.f)` at
	// function entry, recorded, makes the field heap-owned on EVERY path out
	// of this function — the store paths then reclaim the displaced dup at
	// each taken store, and the call-site transfer
	// (transfer_ref_param_field_records) may record the field for the caller
	// soundly. Without the dup, a not-taken branch would leave the pre-call
	// value (possibly rodata) behind an un-soundable record (the leak the
	// allmark port's branch-store repro D reported).
	emit_ref_param_entry_dups(node, status);

	const end_ref_string_entries = begin_ref_string_entries(node, status);
	build_block_node(node, status, false);
	end_ref_string_entries();

	status.nir_emit_ctx = old_nir_ctx;

	status.function_ref_params = old_ref_params;
	status.ref_local_vars = old_ref_locals;
	status.ref_slot_vars = old_slot_locals;
	status.class_vars = old_class_vars;
	status.ref_class_params = old_ref_class_params;
	status.ref_class_param_types = old_ref_class_param_types;
	status.ref_trait_params = old_ref_trait_params;
	status.ref_trait_param_types = old_ref_trait_param_types;
	status.function_variadic_params = old_variadic_params;
	status.function_view_params = old_view_params;
	status.function_return_type = old_return_type;
	status.variable_types = old_variable_types;
	status.nullable_ret_has_param = old_nullable_ret_has;
	status.current_function_name = old_function_name;
	status.entry_main_body = old_entry_main_body;
	status.current_function = old_current_function;
	status.closure_env = old_closure_env;

	// Auto-free the fall-through path. A body that cannot fall through (its
	// last statement is a `return`, or an if/else whose every arm returns) has
	// already emitted its frees at the return site, so the epilogue's copy
	// would be unreachable text after the `return` — skip the emission, but
	// still drop the records so they don't leak into the next function build.
	// A function with only a CONDITIONAL early return does fall through and
	// still needs this reclaim, or it would leak every declaration on that path.
	if (statements_definitely_return(node.statements)) {
		discard_string_field_records(status, status.scoped_declarations);
	} else {
		if (is_entry_main) emit_daemon_exit_c(status);
		build_auto_free(status);
	}

	// In audit mode, call nomen_audit_check (from audit_runtime.c) at main exit.
	// It prints "LEAK: N allocation(s)" when the balanced malloc/free counter
	// (maintained by the nomen_*_wrap allocators) is non-zero, which
	// check_output asserts against. Mirrors the aarch64 backend's audit hook.
	// The ad-hoc "Malloc balance" printf is gone — the C backend now routes
	// through the same audit_runtime.c as aarch64 instead of its own counter.
	//
	// If the pool was used (spawn was emitted), shut it down first so the
	// workers array is freed before the audit runs. Without this, the pool's
	// atexit handler fires after audit_check, and the workers array shows up
	// as a false positive leak.
	// Fibers: run anything still queued (a cooperative fire-and-forget, or a
	// fiber spawned but never waited on) so its allocations are freed before
	// the audit check — mirrors the pool shutdown above.
	if (is_entry_main) emit_string_global_frees(status);
	if (is_entry_main && status.used_fibers) {
		status.code += `\n__nomen_fiber_drain_all();\n`;
		// Tear the netpoller down (join the poller thread, free its slots)
		// so the audit sees a balanced allocator.
		status.code += `__nomen_io_shutdown();\n`;
	}

	if (is_entry_main && status.audit) {
		// The pool shutdown frees the workers array, so it must run before
		// the audit check. Any concurrency primitive in the TU pulls the
		// runtime (and its declarations), so gate on used_fibers — NOT on a
		// header-text search: in split builds the definitions live in the
		// system TU's code, not this TU's headers.
		if (status.used_fibers) {
			status.code += `\n__nomen_pool_shutdown();\n`;
		}
		status.code += `\nnomen_audit_check();\n`;
	}

	// C's main returns int. A Nomen main with no explicit return falls through
	// to here; emit `return 0;` so clang doesn't reject the fall-through.
	// Entry main only — a nested main is an ordinary (void) function.
	if (is_entry_main) {
		status.code += `return 0;\n`;
	}

	const body = end_code_scratch(status, before_body);
	status.code += mark_unused_params(signature, body);
	status.code += body;
	status.code += `}\n\n`;
	status.code += c_line_reset(status.debug);

	leave_c_scope(status);
	status.scoped_declarations = old_scoped_declarations;
	status.deferred_frees = old_deferred_frees;
	status.c_borrow_only_strings = old_borrow_only;
	status.force_heap_strings = old_force_heap;
	status.c_alias_owns_flags = old_alias_owns_flags;
	status.c_mv_owns_flags = old_mv_owns_flags;
	status.pending_mv_owns_sets = old_pending_mv_owns;
	status.c_moved_heap_arrays = old_moved_heap_arrays;
	status.owned_array_params = old_owned_array_params;
	status.alias_decl_frames = old_alias_decl_frames;
	status.class_alias_vars = old_class_alias_vars;
	status.class_alias_source_map = old_class_alias_source_map;
	status.aliased_class_sources = old_aliased_class_sources;
	status.string_borrow_vars = old_string_borrow_vars;
	status.moved_string_vars = old_moved_string_vars;
	status.heap_string_fields = old_heap_string_fields;
	status.heap_strings = old_heap_strings;
	status.owned_string_vars = old_owned_string_vars;
	status.string_join_owned_vars = old_string_join_owned_vars;
	status.heap_array_vars = old_heap_array_vars;
	status.stack_array_lengths = old_stack_array_lengths;
	status.stack_array_vars = old_stack_array_vars;
	status.moved = old_moved;
}

/**
 * Emit the entry-dup for every `ref` value-struct param string field the
 * body stores through CONDITIONALLY (see ref_param_entry_dup_fields):
 * `{ field = nomen_str_dup(field) }` at function entry, recorded in
 * heap_string_fields, so the field is heap-owned on every path out of the
 * function and the call-site record transfer is sound. Nullable string
 * fields guard the dup (a null pair stores as null — free(NULL) is a
 * no-op on every reclaim path).
 */
function emit_ref_param_entry_dups(node: FunctionNode, status: BuildStatus) {
	const dups = ref_param_entry_dup_fields(node, status.structs);
	if (!dups.size) return;
	for (const param of node.params ?? []) {
		if (param.is_self_param) continue;
		if (!(param.is_ref || param.type.is_ref)) continue;
		const fields = dups.get(param.name);
		if (!fields?.size) continue;
		const struct = structs_named(status.structs, param.type.name).find(
			(s) => !s.is_simple_type && !s.is_class,
		);
		const base = c_function_name(param.name);
		for (const field of fields) {
			const nullable = !!struct?.fields.find((f) => f.name === field)?.type.is_nullable;
			if (nullable) {
				status.code += `if (${base}->${field}.ptr) {\n`;
			}
			const temp = `_dup_t_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			status.code += `nomen_string ${temp} = nomen_str_dup(${base}->${field});\n`;
			status.code += `${base}->${field} = ${temp};\n`;
			if (nullable) {
				status.code += `}\n`;
			}
			if (!status.heap_string_fields) status.heap_string_fields = new Set<string>();
			status.heap_string_fields.add(`${param.name}.${field}`);
		}
	}
}

function emit_nested_declarations(node: FunctionNode, status: BuildStatus) {
	const block = node as unknown as BlockNode;

	// Gather structs, traits, enums, bitsets
	for (let child of block.statements) {
		switch (child.node_type) {
			case "struct": {
				const struct = child as StructNode;
				status.structs.push(struct);
				break;
			}
			case "trait": {
				const trait = child as TraitNode;
				status.traits.push(trait);
				break;
			}
			case "enum": {
				status.enums.push(child as EnumNode);
				break;
			}
			case "bitset": {
				status.bitsets.push(child as BitsetNode);
				break;
			}
		}
	}

	// Emit struct forward declarations to headers
	for (let child of block.statements) {
		if (is_struct_node(child)) {
			const struct = child as StructNode;
			if (!struct.is_simple_type && !struct.is_generic) {
				status.headers += `struct ${struct.name};\n`;
			}
		}
	}

	// Pass 1: Emit struct bodies (skipped if already emitted at root level)
	for (let child of block.statements) {
		if (is_struct_node(child)) {
			// Struct bodies/typedefs reference enum-typed fields and signature
			// types; pull those enum typedefs into the header first.
			emit_enum_deps_for_struct(child as StructNode, status);
			build_struct_body(child as StructNode, status);
		}
	}

	// Pass 2: Build traits, enums, bitsets, struct functions, then functions
	for (let child of block.statements) {
		if (is_trait_node(child)) {
			build_trait_node(child, status);
		}
	}

	for (let child of block.statements) {
		if (child.node_type === "enum") {
			// Dependency-ordered so a nested enum whose payload is another
			// (later-declared) nested enum emits its dependency's typedef
			// first; idempotent when the root pass already pulled it forward.
			emit_enum_in_order(child as EnumNode, status);
		}
	}

	for (let child of block.statements) {
		if (child.node_type === "bitset") {
			build_bitset_node(child as BitsetNode, status);
		}
	}

	for (let child of block.statements) {
		if (is_struct_node(child)) {
			build_struct_node(child, status);
		}
	}

	for (let child of block.statements) {
		if (is_function_node(child)) {
			build_function_node(child, status);
		}
	}
}
