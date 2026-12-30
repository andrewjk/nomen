import { emit_c_trace } from "../build_common/trace.ts";
import TraitNode from "../nodes/TraitNode.ts";
import build_node from "./build_node.ts";
import build_parameter_node from "./build_parameter_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { enter_c_scope, leave_c_scope } from "./utils/c_scope.ts";
import c_type from "./utils/c_type.ts";
import { begin_code_scratch, end_code_scratch } from "./utils/code_scratch.ts";
import mark_unused_params from "./utils/mark_unused_params.ts";

export default function build_trait_node(node: TraitNode, status: BuildStatus) {
	// We only need to build a trait node if there are default functions
	//if (!node.functions.find((f) => f.has_body)) {
	//  return;
	//}

	// TODO: Only if top-level
	status.headers += `// Trait ${node.name}\n`;
	status.code += `// Trait ${node.name}\n`;

	// Declare the trait as an opaque struct (forward-declared in headers).
	// Trait-typed values in C are always POINTERS to this struct — either a
	// class instance (already heap-allocated) or a boxed value struct that
	// conforms to the trait. Function return types, parameter types, and
	// locals that reference a trait emit `struct <Trait> *` explicitly (see
	// build_struct_functions / build_parameter_node / c_param_decl), so the
	// typedef itself just needs to exist as an incomplete type. The full
	// struct body is never emitted — there are no trait-typed values stored
	// by value (they're always boxed behind a pointer).
	status.headers += `struct ${node.name};\n`;
	status.code += `typedef struct ${node.name}\n{\n`;
	status.code += `} ${node.name};\n`;

	// Build the trait's default functions
	for (let func of node.functions) {
		if (!func.has_body) {
			continue;
		}
		// A generic trait's default bodies reference its type params (e.g.
		// `T`), unresolved at the trait level; a `Self`-bearing reflection
		// default (the derive traits' `#for` bodies) resolves only per
		// conformer. Both are cloned + substituted per conformer
		// (synthesize_generic_trait_defaults / utils/trait_defaults.ts) and
		// emitted as struct methods, so skip the broken trait-level
		// emission.
		if (node.type_params.length > 0 || func.is_generic) {
			continue;
		}

		const old_self_is_ref = status.self_is_ref;
		const self_param = func.params[0]?.is_self_param ? func.params[0] : null;
		status.self_is_ref = !!self_param?.is_ref;

		// Per-body state, exactly like every other function builder: without
		// this, the body's hoisted `_param_N` temps (an interpolation arg, a
		// call argument) stay in the ENCLOSING scope's declaration frames and
		// a later function's scope-exit auto-free emits frees for identifiers
		// it never declared (undeclared-identifier compile errors). The
		// string-ownership sets are name-keyed for the same reason.
		const old_scoped_declarations = status.scoped_declarations;
		status.scoped_declarations = enter_c_scope(status);
		const old_deferred_frees = status.deferred_frees;
		status.deferred_frees = [];
		const old_string_borrow_vars = status.string_borrow_vars;
		status.string_borrow_vars = new Set();
		const old_moved_string_vars = status.moved_string_vars;
		status.moved_string_vars = new Set();
		const old_heap_strings = status.heap_strings;
		status.heap_strings = new Set();
		const old_owned_string_vars = status.owned_string_vars;
		status.owned_string_vars = new Set();

		// Define the function
		// HACK: Need to map names to types
		// The signature builds into a scratch buffer so its text can be
		// copied to the header without a substring of (and a full-rope
		// flatten of) the accumulated code — see code_scratch.ts.
		const saved_sig = begin_code_scratch(status);
		status.code += `${c_type(func.return_type.name || "void")} ${node.name}_${func.name.replace(/#/g, "")}(`;
		for (let i = 0; i < func.params.length; i++) {
			if (i > 0) {
				status.code += ", ";
			}
			build_parameter_node(func.params[i], status);
		}
		status.code += `)`;

		// TODO: Only if top-level
		const signature = end_code_scratch(status, saved_sig);
		status.code += signature;
		status.headers += `${signature};\n`;

		status.code += `\n{\n`;
		const before_body = begin_code_scratch(status);
		emit_c_trace(
			status,
			`${node.name}_${func.name.replace(/#/g, "")}`,
			`${node.name}.${func.name}`,
			node.is_library,
		);

		// `self` is read through the pointer (see build_value_node); the
		// former `struct T _self = *self;` copy had no readers.
		for (let child of func.statements) {
			build_node(child, status, true);
		}
		const body = end_code_scratch(status, before_body);
		status.code += mark_unused_params(signature, body);
		status.code += body;
		status.code += `}\n`;
		// The body's hoisted temps were freed by the body's own tail; drop the
		// (now empty) frame so nothing leaks into the enclosing scope.
		leave_c_scope(status);
		status.deferred_frees = old_deferred_frees;
		status.string_borrow_vars = old_string_borrow_vars;
		status.moved_string_vars = old_moved_string_vars;
		status.heap_strings = old_heap_strings;
		status.owned_string_vars = old_owned_string_vars;
		status.scoped_declarations = old_scoped_declarations;
		status.self_is_ref = old_self_is_ref;
	}

	status.headers += "\n";
	status.code += "\n";
}
