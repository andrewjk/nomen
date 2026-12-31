import { c_line_directive } from "../build_common/debug_info.ts";
import emission_label from "../build_common/emission_label.ts";
import { function_fields, put_back_function_fields } from "../build_common/function_fields.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { has_flag_name, is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import { function_returns_owned } from "../build_common/string_return_analysis.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { SIMPLE_TYPES } from "../built_in_types.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import BitsetNode from "../nodes/BitsetNode.ts";
import type BlockNode from "../nodes/BlockNode.ts";
import { is_function_node, is_struct_node, is_trait_node } from "../nodes/check_node_type.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import EnumNode from "../nodes/EnumNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import StructNode from "../nodes/StructNode.ts";
import TraitNode from "../nodes/TraitNode.ts";
import build_bitset_node from "./build_bitset_node.ts";
import build_function_node from "./build_function_node.ts";
import build_struct_body from "./build_struct_body.ts";
import {
	build_struct_body_to_header,
	emit_by_value_return_type_headers,
} from "./build_struct_body.ts";
import build_struct_node, { build_struct_user_specializations } from "./build_struct_node.ts";
import build_trait_node from "./build_trait_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { emit_stmt_from_nir } from "./emit_nir.ts";
import c_function_name from "./utils/c_function_name.ts";
import c_type from "./utils/c_type.ts";
import emit_allocations from "./utils/emit_allocations.ts";
import emit_enum_in_order, { emit_enum_deps_for_struct } from "./utils/emit_enum_in_order.ts";
import { should_emit_definition } from "./utils/is_system_definition.ts";
import { declare_string_global, is_string_global_decl } from "./utils/string_global.ts";
import { declare_struct_global } from "./utils/struct_global.ts";

export default function build_block_node(
	node: BlockNode,
	status: BuildStatus,
	with_declarations = true,
) {
	// Gather structs, traits and funcs that might be used before they are declared
	gather_structs(node, status);

	// Names of top-level non-primitive `const` declarations (e.g. geometry
	// type constants like `DEFAULT_PARAMS`) that are inlined at every use site
	// by `build_value_node` rather than emitted as a file-scope global — the
	// initializer is typically a struct constructor call, which is not a
	// valid file-scope constant expression in C. The statement loop below
	// skips these declarations; uses resolve them through
	// `status.top_level_consts`.
	const inlined_const_names = new Set<string>();
	if (node.node_type === "root") {
		for (const child of node.statements) {
			if (child.node_type !== "declare") continue;
			const decl = child as DeclarationNode;
			if (decl.declaration !== "const") continue;
			if (!decl.type?.name || !decl.value) continue;
			if (SIMPLE_TYPES.includes(decl.type.name)) continue;
			if (decl.type.is_array) continue;
			inlined_const_names.add(decl.name);
			if (!status.top_level_consts) status.top_level_consts = new Map();
			status.top_level_consts.set(decl.name, decl);
		}
	}

	// Pre-pass: record every user function that returns an OWNED heap string
	// (a computed/concatenated result, not a borrowed field). Callers use this
	// (build_auto_free / build_return_node) to free the result at scope exit
	// and to avoid redundant strdup. Runs before any function body is built so
	// a call is correctly classified even when the callee is defined later.
	gather_heap_returning_functions(node, status);

	// Module-level runtime statements cannot live at C file scope: a bare
	// compound statement (an `async { }` block) is a syntax error, and a `var`
	// whose initializer is a call (`var ch = Channel<int>()`) is not a
	// compile-time constant. Collect them — in source order — so
	// build_function_node can splice them into main's body as a prologue;
	// the hoist and tail loops below skip what was collected. Constant
	// initializer forms (literals) stay file-scope globals: they are valid C
	// and may be referenced by other functions.
	const module_init_statements: BaseNode[] = [];
	if (node.node_type === "root" && with_declarations) {
		const is_literal_init = (value: BaseNode | undefined): boolean => {
			if (!value || value.node_type !== "value") return false;
			const text = (value as unknown as { value: string }).value ?? "";
			return (
				text.startsWith('"') ||
				/^(\+|-)?\d+(\.\d+)?$/.test(text) ||
				text === "true" ||
				text === "false" ||
				text === "null"
			);
		};
		for (const child of node.statements) {
			const is_type_shape =
				is_struct_node(child) ||
				is_trait_node(child) ||
				is_function_node(child) ||
				child.node_type === "enum" ||
				child.node_type === "bitset";
			if (is_type_shape) continue;
			if (child.node_type === "declare") {
				const decl = child as DeclarationNode;
				if (decl.declaration === "const") continue;
				if (inlined_const_names.has(decl.name)) continue;
				if (is_string_global_decl(decl)) {
					// A string global: file-scope pair + owns flag, set by the
					// prologue (string_global.ts), literal or not.
					declare_string_global(decl.name, status);
					decl.is_module_init = true;
					module_init_statements.push(child);
					continue;
				}
				// (A `null` struct is main's to destroy, if it's ever set.)
				const nullable_struct = is_nullable_struct_type(decl.type, status);
				if (is_literal_init(decl.value) && !nullable_struct) continue;
				// A root-scope CLASS var must be a FILE-scope definition: other
				// functions reference it, and a main-local copy shadows the
				// global and leaves every other function's read undeclared
				// (BUGS.md #5). The definition goes into the header preamble
				// (ahead of every function; `struct X *g;` forward-declares the
				// tag, completed by the typedef below); the spliced prologue
				// emission becomes the initializer assignment
				// (build_declaration_node's is_module_init arm).
				//
				// STRUCT_PLAN_3 Phase R tranche 3: an OWNING-STRUCT global takes
				// the same shape as an inline VALUE — `struct Channel sink;` at
				// file scope (a tentative definition, zeroed), the prologue
				// assignment runs the constructor through `&sink`, and teardown
				// rides the value-struct destroy arm (no free).
				const cls =
					decl.type?.name && !decl.type.is_array && !decl.type.is_view
						? structs_named(status.structs, decl.type.name).find((s) => s.is_class)
						: undefined;
				// A generic global (`pub var log = List<string>()`) resolves to
				// its monomorphized struct (`List_string`) — kept main-local, a
				// method's read of it was undeclared (or bound to a libc name).
				const owning_global =
					!cls &&
					decl.type?.name &&
					!decl.type.is_array &&
					!decl.type.is_view &&
					!decl.type.is_nullable
						? structs_named(status.structs, mono_type_name(decl.type)).find(
								(s) => !s.is_class && !s.is_simple_type && !s.is_generic,
							)
						: undefined;
				// A trait-typed root global's storage is a `void *` handle to
				// the boxed concrete instance (the same pointer storage a
				// trait-typed local uses). The definition goes at file scope
				// (ahead of every function) and the prologue emission becomes
				// the initializer ASSIGNMENT — a main-local `void *g = ...`
				// would shadow the global and leave other functions' reads
				// undeclared (BUGS.md #5).
				const trait_global =
					!cls && !owning_global && decl.type?.name && !decl.type.is_array && !decl.type.is_view
						? status.traits.find((t) => t.name === decl.type.name)
						: undefined;
				if (nullable_struct) {
					const name = c_function_name(decl.name);
					status.headers += `struct ${mono_type_name(decl.type)} ${name};\n`;
					status.headers += `unsigned char ${has_flag_name(name)} = 0;\n`;
					decl.is_module_init = true;
				} else if (cls && !decl.type.type_args?.length) {
					status.headers += `struct ${cls.name} *${c_function_name(decl.name)} = (void *)0;\n`;
					decl.is_module_init = true;
				} else if (owning_global) {
					status.headers += `struct ${owning_global.name} ${c_function_name(decl.name)};\n`;
					declare_struct_global(decl, status);
					decl.is_module_init = true;
				} else if (trait_global) {
					status.headers += `void *${c_function_name(decl.name)} = (void *)0;\n`;
					decl.is_module_init = true;
					// A global's trait binding must be visible from every
					// function (class_vars is reset per body): record it so
					// `build_vtable_target` passes the handle by value rather
					// than taking its address (which would dispatch on the
					// handle slot, not the instance).
					if (!status.trait_class_globals) status.trait_class_globals = new Map();
					status.trait_class_globals.set(decl.name, decl.type.name);
				}
				module_init_statements.push(child);
			} else {
				module_init_statements.push(child);
			}
		}
		if (module_init_statements.length > 0) {
			status.module_init_statements = module_init_statements;
		}
	}
	const module_init_set = new Set(module_init_statements);

	// When called from inside a function body (e.g. main), skip struct/function
	// declarations — they're already emitted at file scope by the root's
	// build_block_node call and would produce invalid C if nested inside a function.
	if (with_declarations) {
		// Emit all struct forward declarations to headers before building anything,
		// so that function declarations can reference struct types not yet built.
		// Recurse into function bodies (commonly `main`) so that a type nested
		// inside a function is forward-declared before a monomorphized struct
		// hoisted to root scope references it (e.g. `struct Box<T>{var T item}`
		// monomorphized to `Box_Point`, where `Point` lives inside `main`).
		// Mirrors the recursion in gather_structs.
		const forward_declared = new Set<string>();
		const forward_declare = (block: BlockNode) => {
			for (let child of block.statements) {
				if (is_struct_node(child)) {
					const struct = child as StructNode;
					if (!struct.is_simple_type && !struct.is_generic && !forward_declared.has(struct.name)) {
						forward_declared.add(struct.name);
						status.headers += `struct ${struct.name};\n`;
					}
				} else if ((child as any).node_type === "func") {
					const func = child as FunctionNode;
					if (func.statements?.length) forward_declare(func);
				}
			}
		};
		forward_declare(node);

		// Emit to the HEADER the full typedef of every value struct returned
		// by value from a prototyped function/method (plus its embedded
		// value-struct deps). Must run before any code body is emitted: the
		// lazy signature-time emission in build_struct_node races the nested
		// struct pass, which has already written a code-body copy of the
		// returned struct — the header copy then collides with it. This
		// pre-pass owns the typedef in the header and suppresses the code copy.
		emit_by_value_return_type_headers(node, status);

		// Pass 1: Emit enum typedefs FIRST. Enum typedefs land in the header,
		// and struct bodies/trait signatures reference them (a struct field of
		// enum type uses the enum's typedef; the aarch64 companion follows the
		// same enums-before-structs order). Monomorphized enums hoisted to root
		// scope may embed types that are nested inside a function body, so each
		// emission pulls its by-value payload dependencies first (see
		// emit_enum_in_order).
		for (let child of node.statements) {
			if (child.node_type === "enum") {
				if (
					!should_emit_definition(
						child,
						status.emit_mode,
						status.structs,
						status.system_struct_names,
					)
				)
					continue;
				emit_enum_in_order(child as EnumNode, status);
			}
		}

		for (let child of node.statements) {
			if (child.node_type === "bitset") {
				if (
					!should_emit_definition(
						child,
						status.emit_mode,
						status.structs,
						status.system_struct_names,
					)
				)
					continue;
				build_bitset_node(child as BitsetNode, status);
			}
		}

		// Pass 2: Build traits, then struct typedefs, so that all types are fully
		// defined before any struct functions are emitted (which may access fields
		// of other structs).
		// Struct typedefs are emitted in dependency order: if struct A has a
		// by-value field of struct B, B is emitted first (C requires complete
		// types for by-value fields).
		// Emit struct typedefs, gated by origin. System struct typedefs
		// are routed to the system TU's HEADERS (system.h) so the user TU reaches
		// them via `#include "system.h"` for by-value use; user struct typedefs
		// stay in the user TU. (See emit_struct_in_order for the header swap.)
		const emitted_structs = new Set<StructNode>();
		for (let child of node.statements) {
			if (is_struct_node(child)) {
				if (
					!should_emit_definition(
						child,
						status.emit_mode,
						status.structs,
						status.system_struct_names,
					)
				)
					continue;
				emit_struct_in_order(child as StructNode, status, emitted_structs);
			}
		}

		for (let child of node.statements) {
			if (is_trait_node(child)) {
				if (
					!should_emit_definition(
						child,
						status.emit_mode,
						status.structs,
						status.system_struct_names,
					)
				)
					continue;
				build_trait_node(child, status);
			}
		}

		const at_root = node.node_type === "root" ? function_fields(status) : undefined;
		for (let child of node.statements) {
			if (at_root) put_back_function_fields(status, at_root);
			if (is_struct_node(child)) {
				if (
					!should_emit_definition(
						child,
						status.emit_mode,
						status.structs,
						status.system_struct_names,
					)
				) {
					if (status.emit_mode === "user") build_struct_user_specializations(child, status);
					continue;
				}
				build_struct_node(child, status);
			}
		}
		if (at_root) put_back_function_fields(status, at_root);

		// Emit forward declarations for top-level primitive constants (e.g.
		// `const float ln10 = ...`) so function bodies can reference them.
		// Only run at the root level — inner blocks (if/while/for bodies) also
		// default to with_declarations=true but their locals must not be
		// forward-declared as globals. Non-primitive `const` declarations are
		// NOT forward-declared here — they're inlined at use sites (see
		// `inlined_const_names` above) so they have no file-scope global.
		if (node.node_type === "root") {
			for (let child of node.statements) {
				if (child.node_type === "declare") {
					const decl = child as DeclarationNode;
					if (!decl.func_params && SIMPLE_TYPES.includes(decl.type.name)) {
						if (decl.type.is_array) {
							// A global fixed-size array (e.g. `const nums = Array(1, 2, 3)`
							// lowered to `long nums[3] = {...}`) is defined before the
							// functions (see the hoist loop below). Forward-declare it
							// as an incomplete array so other translation units can
							// subscript it (e.g. `nums.at(0)` → `nums[0]`).
							status.headers += `extern ${c_type(decl.type.name)} ${c_function_name(
								decl.name,
							)}[];\n`;
						} else {
							status.headers += `extern ${c_type(decl.type.name)} ${c_function_name(decl.name)};\n`;
						}
					}
				}
			}
		}

		// Hoist top-level (program-scope AND library-scope) global definitions
		// ahead of ALL function definitions. Function bodies read these globals,
		// and C requires the definition to be visible before the use: when the
		// definitions trailed the functions, every use relied on the `foreign`
		// declarations above (or, before those existed, on compiler leniency —
		// clang has been observed flipping between accepting and rejecting the
		// same bytes). The aarch64 backend already gets this ordering for free
		// via its data section (labels are order-independent; C text is not).
		// Library globals sit after `main` in the source, so keeping source
		// order for them would define them after their (only) readers. Run
		// before the function pass; inner blocks never enter (root-gated) and
		// non-primitive consts emit nothing (inlined at use sites, see
		// `inlined_const_names`).
		if (node.node_type === "root") {
			for (let index = 0; index < node.statements.length; index++) {
				const child = node.statements[index];
				if (child.node_type !== "declare") continue;
				if (inlined_const_names.has((child as DeclarationNode).name)) continue;
				if (module_init_set.has(child)) continue;
				if (
					!should_emit_definition(
						child,
						status.emit_mode,
						status.structs,
						status.system_struct_names,
					)
				)
					continue;
				status.code += c_line_directive(status.debug, child.start);
				emit_allocations(child, status);
				// NIR-driven dispatch (canonical-IR stage 2, C backend): the root
				// statement list has no published emission ctx, so this falls
				// back to the plain AST walk — same as the tail loop did.
				emit_stmt_from_nir(child, index, node.statements, status);
			}
		}

		for (let child of node.statements) {
			if (at_root) put_back_function_fields(status, at_root);
			if (is_function_node(child)) {
				if (
					!should_emit_definition(
						child,
						status.emit_mode,
						status.structs,
						status.system_struct_names,
					)
				)
					continue;
				build_function_node(child, status);
			}
		}
		if (at_root) put_back_function_fields(status, at_root);
	}

	// Module-level runtime statements (an `async { }` block, an expression
	// statement, a `var` initialized by a call) cannot live at C file scope —
	// the root scan collected them into status.module_init_statements. Splice
	// them here as main's prologue (a function body: with_declarations is
	// false), in source order — their declarations become scoped locals freed
	// at main's exit, and the prologue array is not the NIR ctx's list, so
	// the emitter falls back to the plain AST walk for exactly these
	// statements. ENTRY main only (no `label_name`): a nested main builds
	// first in this backend (its definitions hoist ahead of the enclosing
	// function) and must not consume the entry's prologue.
	if (
		!with_declarations &&
		(node as unknown as { name?: string }).name?.toLocaleLowerCase() === "main" &&
		!(node as unknown as { label_name?: string }).label_name &&
		status.module_init_statements?.length
	) {
		const prologue = status.module_init_statements;
		status.module_init_statements = undefined;
		for (const stmt of prologue) {
			status.code += c_line_directive(status.debug, stmt.start);
			emit_allocations(stmt, status);
			emit_stmt_from_nir(stmt, prologue.indexOf(stmt), prologue, status);
		}
	}

	// Build the block's statements
	for (let index = 0; index < node.statements.length; index++) {
		const child = node.statements[index];
		if (module_init_set.has(child)) continue;
		if (
			!is_trait_node(child) &&
			!is_struct_node(child) &&
			!is_function_node(child) &&
			child.node_type !== "enum" &&
			child.node_type !== "bitset" &&
			!(child.node_type === "declare" && inlined_const_names.has((child as DeclarationNode).name))
		) {
			// Root-scope globals were hoisted ahead of the function pass above
			// (C requires the definition before the use); the tail loop only
			// emits them for a root built without declarations (which never
			// happens today) and otherwise routes non-declare statements. The
			// emit_mode gating is applied by the hoist loop.
			if (node.node_type === "root" && with_declarations && child.node_type === "declare") {
				continue;
			}
			// A while statement's condition allocations are handled by the
			// while builder itself — it re-evaluates them inside the loop
			// condition each iteration (a pre-loop evaluation would freeze any
			// temp capturing a loop-mutated variable).
			status.code += c_line_directive(status.debug, child.start);
			if (child.node_type !== "while") {
				emit_allocations(child, status);
			}
			// NIR-driven dispatch (canonical-IR stage 2, C backend): consumes
			// the index-aligned NIR entry when the emission ctx owns this
			// statement list; falls back to the plain AST walk otherwise.
			emit_stmt_from_nir(child, index, node.statements, status);
			// Nothing after it runs, and another `return` would declare a second
			// `_return_val`.
			if (child.node_type === "return") break;
		}
	}
}

function gather_structs(block: BlockNode, status: BuildStatus) {
	for (let node of block.statements) {
		switch (node.node_type) {
			case "struct": {
				const struct = node as StructNode;
				status.structs.push(struct);
				break;
			}
			case "trait": {
				const trait = node as TraitNode;
				status.traits.push(trait);
				break;
			}
			case "enum": {
				status.enums.push(node as EnumNode);
				break;
			}
			case "bitset": {
				status.bitsets.push(node as BitsetNode);
				break;
			}
			case "func": {
				// Recurse into function bodies: user-defined types nested inside
				// a function (commonly `main`) must be in status.structs before
				// monomorphized generics that reference them are built.
				const func = node as FunctionNode;
				if (func.statements?.length) {
					gather_structs(func, status);
				}
				break;
			}
		}
	}
}

function gather_heap_returning_functions(block: BlockNode, status: BuildStatus) {
	if (!status.heap_returning_functions) status.heap_returning_functions = new Set();
	// Ownership of a string return is the SIGNATURE's: every `string` return
	// hands the caller an owned heap string — the return boundary strdup's
	// literals, field borrows and `ref out` call results (see
	// build_return_node) — except a `ref out string` function's, which lends
	// a borrow (build_common/string_return_analysis.ts).
	const visit = (func: FunctionNode) => {
		if (func.return_type?.name === "string" && func.name) {
			const owned = function_returns_owned(func);
			func.returns_string_borrow = !owned;
			if (owned) status.heap_returning_functions!.add(c_function_name(emission_label(func)));
		}
		for (const stmt of func.statements ?? []) {
			if (is_function_node(stmt)) visit(stmt as FunctionNode);
		}
	};
	const visit_method = (struct_name: string, func: FunctionNode) => {
		if (func.return_type?.name !== "string" || !func.name) return;
		if (function_returns_owned(func)) {
			const method_c_name = func.name.replace(/#/g, "");
			status.heap_returning_functions!.add(`${struct_name}_${method_c_name}`);
		}
	};
	for (const node of block.statements) {
		if (is_function_node(node)) {
			visit(node as FunctionNode);
		} else if (is_struct_node(node)) {
			const struct = node as StructNode;
			for (const fn of struct.functions ?? []) {
				visit_method(struct.name, fn as FunctionNode);
			}
		}
	}
}

function emit_struct_in_order(struct: StructNode, status: BuildStatus, emitted: Set<StructNode>) {
	if (emitted.has(struct)) return;
	if (struct.is_generic || struct.is_simple_type) return;
	emitted.add(struct);

	// Pull enum typedefs referenced by this struct's fields or method
	// signatures into the header BEFORE the struct pass emits prototypes that
	// name them (e.g. a hoisted `List<Maybe>` naming a nested `Maybe`). The
	// root enum pass only covers root-statement enums; dependency-ordered and
	// idempotent via emitted_enums.
	emit_enum_deps_for_struct(struct, status);

	// Emit dependencies first: any by-value struct field needs the referenced
	// struct to be fully defined beforehand. Generic field types (e.g.
	// Map<int,int>) are monomorphized to concrete names (Map_int_int), so
	// resolve the monomorphized name when looking up the dependency.
	for (const field of struct.fields) {
		const mono_name = mono_type_name(field.type);
		const dep = structs_named(status.structs, mono_name).find(
			(s) => !s.is_simple_type && !s.is_generic,
		);
		if (dep && !emitted.has(dep)) {
			emit_struct_in_order(dep, status, emitted);
		}
	}

	// In system mode, route the typedef to HEADERS (system.h) via the same
	// buffer-swap build_struct_node uses for by-value returns. The user TU
	// `#include`s system.h, so it sees System struct definitions for by-value
	// use (e.g. `struct File r = File_init()`) without those definitions
	// leaking user-type references into the system TU.
	if (status.emit_mode === "system") {
		build_struct_body_to_header(struct, status, true);
	} else {
		build_struct_body(struct, status);
	}
}
