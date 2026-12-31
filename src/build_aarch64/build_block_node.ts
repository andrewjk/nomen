import type BuildStatus from "../build_c/BuildStatus.ts";
import { should_emit_definition } from "../build_c/utils/is_system_definition.ts";
import { asm_statement_loc, enter_asm_scope, leave_asm_scope } from "../build_common/debug_info.ts";
import emission_label from "../build_common/emission_label.ts";
import { function_fields, put_back_function_fields } from "../build_common/function_fields.ts";
import { is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import { statement_partial_moves } from "../build_common/partial_moves.ts";
import { function_returns_owned } from "../build_common/string_return_analysis.ts";
import { takes_temp } from "../build_common/string_return_analysis.ts";
import { param_is_string_transfer } from "../build_common/string_transfer.ts";
import { SIMPLE_TYPES } from "../built_in_types.ts";
import { ungroup } from "../check/utils/hoist_array_temp.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import BitsetNode from "../nodes/BitsetNode.ts";
import type BlockNode from "../nodes/BlockNode.ts";
import { is_function_node, is_struct_node, is_trait_node } from "../nodes/check_node_type.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import EnumNode from "../nodes/EnumNode.ts";
import type ForLoopNode from "../nodes/ForLoopNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import type LetNode from "../nodes/LetNode.ts";
import StructNode from "../nodes/StructNode.ts";
import TraitNode from "../nodes/TraitNode.ts";
import type Type from "../nodes/Type.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import { emit_daemon_exit_a64 } from "./build_async_block_node.ts";
import build_function_node from "./build_function_node.ts";
import build_struct_node, { build_struct_user_specializations } from "./build_struct_node.ts";
import { emit_stmt_from_nir } from "./emit_nir.ts";
import {
	emit_destroy_for_scope,
	mark_heap_string,
	note_partial_move,
} from "./utils/auto_destroy.ts";
import { emit_asm, ensure_newline } from "./utils/code_buffer.ts";
import emit_allocations from "./utils/emit_allocations.ts";

export default function build_block_node(node: BlockNode, status: BuildStatus) {
	gather_structs(node, status);

	// Top-level (root-scope) non-primitive `const` declarations (e.g. geometry
	// constants like `DEFAULT_PARAMS`) are inlined at every use site by
	// `build_value_node` rather than emitted as a module-scope global — the
	// initializer is typically a struct constructor call, which would emit
	// bare instructions at module scope that never run. The statement loop
	// below skips these declarations; uses resolve them through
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

	// Pre-pass: record every user function/method that returns an OWNED heap
	// string, so a call is classified correctly even when the callee is defined
	// later (e.g. core methods used by main). Callers use this to free the
	// result at scope exit (build_auto_free / emit_string_length).
	gather_heap_returning_functions(node, status);

	// Module-level runtime statements (an `async { }` block, an expression
	// statement, a `var` whose initializer is a call) execute at a bare
	// module scope no function ever runs — and a class-typed root declaration
	// cannot even be BUILT (its storage anchor assumes a stack frame). Collect
	// them — in source order — so build_function_node splices them into
	// main's body as a prologue; the statement loop below skips what was
	// collected. Constant/literal `var` initializers keep their existing
	// module-scope data emission.
	const module_init_statements: BaseNode[] = [];
	if (node.node_type === "root") {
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
				if (decl.declaration === "const") {
					// A root `const string[] = [...]` cannot be a static pointer
					// table: Mach-O arm64 forbids pointer relocations in data
					// sections, so the fat (ptr, len) rows must be stored by
					// RUNTIME code. The declaration still lays out its static
					// storage (length word + zeroed space) at file scope; here
					// it is collected so main's prologue stores the rodata
					// label addresses.
					if (
						decl.type?.name === "string" &&
						decl.type.is_array &&
						decl.value?.node_type === "array"
					) {
						decl.global_runtime_init = true;
						module_init_statements.push(child);
					}
					continue;
				}
				if (inlined_const_names.has(decl.name)) continue;
				// A `var string` global needs writable pair storage, so even a
				// literal one is set by the prologue.
				const string_global =
					decl.type?.name === "string" && !decl.type.is_array && !decl.type.is_view;
				// (A `null` struct is main's to destroy, if it's ever set.)
				const nullable_struct = is_nullable_struct_type(decl.type, status);
				if (is_literal_init(decl.value) && !string_global && !nullable_struct) continue;
				if (string_global) {
					if (!status.string_globals) status.string_globals = new Set();
					status.string_globals.add(decl.name);
				}
				// The initializer runs as main's prologue, but the declaration
				// keeps MODULE-scope storage (a data symbol) — other functions
				// load it by symbol, and a main frame slot leaves those
				// references undefined at link time (BUGS.md #5).
				decl.is_module_init = true;
				// A trait-typed root global's handle binding must be visible
				// from every function (trait_class_frames is reset per body),
				// so record it now — before any function body is built (a
				// consuming function can precede main in source order).
				if (decl.type?.name && status.traits.find((t) => t.name === decl.type.name)) {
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

	if (!status.heap_cleanup_stack) status.heap_cleanup_stack = [];
	status.heap_cleanup_stack.push({
		heap_strings: new Set<string>(),
		heap_slots: [],
		struct_decls: [],
	});

	// D3 transfer: a `mv string` parameter OWNS its buffer — seed its heap
	// record into the function's ROOT cleanup frame (the scope-exit walk is
	// frame-driven, so the seed must land after this push and before the
	// body). Every exit frees the pair unless a consuming `field = mv p`
	// store or a forwarded `mv p` argument marked the name moved — the
	// runtime owns-flag (allocated by mark_heap_string) keeps a CONDITIONAL
	// consumption's not-taken paths reclaiming. Mirrors the C backend's
	// scoped-declaration + `_mv_owns_` flag registration.
	if (node.node_type === "func") {
		const fn = node as FunctionNode;
		for (const p of fn.params) {
			if (param_is_string_transfer(fn, p)) {
				mark_heap_string(status, p.name);
				// The RETURN path reclaims scoped declarations (it walks
				// all_scope_frames), so the param needs a declaration record
				// too — a bare mark only seeds the block-walk frame, and an
				// early `return` skips that walk.
				status.scoped_declarations.push(
					new DeclarationNode(p.start, "private", "var", p.name, p.type),
				);
			}
		}
	}

	// A FUNCTION body's frame already holds the pass-by-value param
	// declarations (seeded by build_function_node's prologue BEFORE this
	// block runs — build_function_node resets scoped_declarations to a
	// fresh array at entry). Capturing `length` here would exclude them
	// from the scope-exit cleanup below, so the callee would never free
	// the shell's strdup'd string fields. Start from 0 so the whole frame
	// — params first, then body locals — is reclaimed. Nested scopes enter
	// through enter_scope_frame (a fresh empty frame), where both forms
	// agree; root frames start empty too.
	const declarations_before = node.node_type === "func" ? 0 : status.scoped_declarations.length;

	const at_root = node.node_type === "root" ? function_fields(status) : undefined;
	for (let child of node.statements) {
		if (at_root) put_back_function_fields(status, at_root);
		if (is_struct_node(child)) {
			if (
				!should_emit_definition(child, status.emit_mode, status.structs, status.system_struct_names)
			) {
				if (status.emit_mode === "user") {
					build_struct_user_specializations(child as StructNode, status);
				}
				continue;
			}
			(status.emitted_struct_names ??= []).push((child as StructNode).name);
			build_struct_node(child as StructNode, status);
		}
	}

	for (let child of node.statements) {
		if (at_root) put_back_function_fields(status, at_root);
		if (is_function_node(child)) {
			if (
				!should_emit_definition(child, status.emit_mode, status.structs, status.system_struct_names)
			)
				continue;
			build_function_node(child as FunctionNode, status);
		}
	}
	if (at_root) put_back_function_fields(status, at_root);

	// Module-level runtime statements (an `async { }` block, an expression
	// statement, a `var` initialized by a call) execute at a bare module
	// scope no function ever runs — and a class-typed root declaration
	// cannot even be BUILT (its storage anchor assumes a stack frame). The
	// root scan collected them into status.module_init_statements; splice
	// them here as main's prologue — INSIDE this block's bookkeeping, so
	// their declarations and storage anchors are reclaimed at the body's
	// scope exit exactly like in-body locals. The prologue array is not the
	// NIR ctx's list, so the emitter falls back to the plain AST walk for
	// exactly these statements.
	if (
		node.node_type !== "root" &&
		(node as FunctionNode).name?.toLocaleLowerCase() === "main" &&
		status.module_init_statements?.length
	) {
		const prologue = status.module_init_statements;
		status.module_init_statements = undefined;
		for (const stmt of prologue) {
			status.last_result_is_heap = false;
			emit_debug_loc(stmt, status);
			emit_allocations(stmt, status);
			emit_stmt_from_nir(stmt, prologue.indexOf(stmt), prologue, status);
		}
	}

	// Debug builds: a nested block (an `if`/`while` body, a `for` loop) is a
	// lexical scope of its own, holding the loop's item/index variables.
	const debug_scope = !!status.debug && node.node_type !== "func" && node.node_type !== "root";
	if (debug_scope) enter_asm_scope(status.debug, loop_variables(node));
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
			// The forwarded-param map is per-statement (emit_allocations resets
			// it): capture the enclosing statement's map BEFORE this child
			// replaces it, and put it back after. A block nested in a
			// statement (a `switch` argument's arms) otherwise left its last
			// child's map behind, and the call's own forwarded `_param_N`
			// args were read as undefined globals (test/differential).
			const prev_forwarded = status.forwarded_param_inits;
			// A while statement's condition allocations are emitted by the
			// while builder itself, at the loop head — a pre-loop evaluation
			// would freeze any temp capturing a loop-mutated variable.
			emit_debug_loc(child, status);
			if (child.node_type !== "while") {
				// An arm's nested `if`/`switch` value (`-> 1 + (if f(g()) -> a
				// else -> b)`) has its condition's temporaries built here, in
				// the arm's own scope, which frees them.
				const value = child.node_type === "let" ? ungroup((child as LetNode).value) : undefined;
				// (So has a `let __t_N`: the value built ahead of it.)
				const hoisted = value && (holds_branch(value) || takes_temp(value));
				emit_allocations(hoisted ? value : child, status);
			}
			// Statement-boundary flag reset (defense in depth for the
			// `last_result_is_heap` contract): the flag is only meaningful
			// WITHIN one statement — an RHS emitter establishes it, the
			// assignment/declaration consumer reads it. Without this, a
			// consumer that forgot its own reset-first clear would read the
			// previous statement's value (the "borrow marked heap → scope-exit
			// free of borrowed bytes" class). Reset-first consumers are
			// unaffected.
			status.last_result_is_heap = false;
			// `mv root.field` (a partial move): the root's teardown — at the
			// scope's exit or a later early exit — skips the field.
			for (const pm of statement_partial_moves(child)) note_partial_move(status, pm.root, pm.field);
			// NIR-driven dispatch (phase 4 stage 2): consumes the index-aligned
			// NIR entry when the emission ctx owns this statement list; falls
			// back to the plain AST walk otherwise. Returns the number of
			// AST statements consumed — the cset fuse (tranche B) consumes a
			// declare AND its following if in one emission.
			const consumed = emit_stmt_from_nir(child, index, node.statements, status);
			index += consumed - 1;
			status.forwarded_param_inits = prev_forwarded;
		}
	}

	if (debug_scope) leave_asm_scope(status.debug);

	// The entry main's fall-through exit: stop here if a daemon still runs.
	if (node.node_type === "func" && status.entry_main_body) emit_daemon_exit_a64(status);
	emit_destroy_for_scope(status, declarations_before);
	status.heap_cleanup_stack.pop();
}

function gather_heap_returning_functions(block: BlockNode, status: BuildStatus) {
	if (!status.heap_returning_functions) status.heap_returning_functions = new Set();
	// Classify the functions/methods DIRECTLY in this block (every nested
	// body runs its own gather). The classification is the signature alone
	// (build_common/string_return_analysis.ts): every `string` return is
	// owned except a `ref out` borrow, the return boundary copying borrowed
	// paths. Stamped on the FunctionNode (`returns_string_borrow`).
	const visit = (func: FunctionNode) => {
		if (!func.name || func.return_type?.name !== "string") return;
		const owned = function_returns_owned(func);
		func.returns_string_borrow = !owned;
		if (owned) {
			status.heap_returning_functions!.add(emission_label(func));
		}
	};
	for (const node of block.statements) {
		if (is_function_node(node)) {
			visit(node as FunctionNode);
		} else if (is_struct_node(node)) {
			const struct = node as StructNode;
			for (const fn of struct.functions ?? []) {
				const func = fn as FunctionNode;
				if (func.name && func.return_type?.name === "string") {
					const owned = function_returns_owned(func);
					func.returns_string_borrow = !owned;
					if (owned) {
						status.heap_returning_functions!.add(`${struct.name}_${func.name.replace(/#/g, "")}`);
					}
				}
			}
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
				// monomorphized generics that reference them are built (e.g.
				// `struct Box<T> { var T item }` monomorphized to `Box_Point`,
				// where `Point` is declared inside `main`). Mirrors the C
				// backend's gather_structs.
				const func = node as FunctionNode;
				if (func.statements?.length) {
					gather_structs(func, status);
				}
				break;
			}
		}
	}
}

/** Whether `value` is a branch, or an operator (or cast) over one. */
function holds_branch(value: BaseNode): boolean {
	if (["if", "match", "switch"].includes(value.node_type)) return true;
	if (!["op", "grouped", "cast"].includes(value.node_type)) return false;
	return child_nodes(value).some(holds_branch);
}

/** A `for` loop's item and index variables, with their types. */
function loop_variables(node: BlockNode): { name: string; type?: Type }[] {
	if (node.node_type !== "for") return [];
	const loop = node as unknown as ForLoopNode;
	const out: { name: string; type?: Type }[] = [];
	for (const v of [loop.item, loop.index]) {
		const value = v as ValueNode | undefined;
		if (value?.node_type === "value" && value.value)
			out.push({ name: value.value, type: value.type });
	}
	return out;
}

/** Debug builds: a `.loc` mapping the statement's instructions to its `.nm`
 *  line (docs/DEBUGGING.md). */
function emit_debug_loc(node: BaseNode, status: BuildStatus): void {
	if (!status.debug) return;
	const loc = asm_statement_loc(status.debug, node, status);
	if (!loc) return;
	ensure_newline(status);
	emit_asm(status, loc);
}
