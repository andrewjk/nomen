import type BuildStatus from "../build_c/BuildStatus.ts";
import array_struct_name from "../build_c/utils/array_struct.ts";
import { enter_asm_function, leave_asm_function } from "../build_common/debug_info.ts";
import { has_destroy, struct_needs_destroy } from "../build_common/destroy_analysis.ts";
import emission_label from "../build_common/emission_label.ts";
import { direct_string_fields } from "../build_common/has_string_fields.ts";
import { owns_strings_uniformly } from "../build_common/has_string_fields.ts";
import { resolve_mono_type, resolve_struct_type } from "../build_common/mono_name.ts";
import {
	moved_variadic_elem_struct,
	moved_variadic_elem_trait,
} from "../build_common/moved_variadic.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import { has_flag_name } from "../build_common/nullable_struct.ts";
import scan_force_heap_strings from "../build_common/scan_force_heap_strings.ts";
import { moved_param_is_consumed } from "../build_common/scan_moved_param_consumed.ts";
import scan_reassigned_vars from "../build_common/scan_reassigned_vars.ts";
import { ref_param_entry_dup_fields } from "../build_common/scan_ref_string_writes.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { trace_function } from "../build_common/trace.ts";
import { ALL_FLOAT_TYPES } from "../built_in_types.ts";
import { lower_function } from "../nir/from_ast.ts";
import type { NirFunction, NirStmt } from "../nir/nir.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type Type from "../nodes/Type.ts";
import { accumulator_tre } from "./accumulator_tre.ts";
import build_block_node from "./build_block_node.ts";
import build_foreign from "./build_foreign.ts";
import { check_c_fallback } from "./build_raw_node.ts";
import { nir_emission_enabled } from "./emit_nir.ts";
import { prepare_nir_forwarding } from "./forward.ts";
import { collect_vector_scratch_loops } from "./neon_plan.ts";
import { emit_function_facts } from "./param_fields.ts";
import { publish_slp_pairs } from "./slp_pair.ts";
import aarch64_size from "./utils/aarch64_size.ts";
import { emit_free } from "./utils/audit.ts";
import { emit_strdup } from "./utils/audit.ts";
import {
	emit_destroy_for_anchor_slot,
	emit_destroy_for_array_elem,
	emit_field_destroys,
	release_heap_string_fields,
	set_trait_class_local,
} from "./utils/auto_destroy.ts";
import { param_partial_moves } from "./utils/auto_destroy.ts";
import { closure_env_layout_a64 } from "./utils/closure_a64.ts";
import { emit_asm } from "./utils/code_buffer.ts";
import { plan_function_promotions } from "./utils/func_regalloc.ts";
import { nir_regalloc_enabled, plan_nir_registers } from "./utils/nir_regalloc.ts";
import {
	install_raw_reload_plan,
	raw_slot_reload_line,
	type RawParamReloadLine,
} from "./utils/raw_reload.ts";
import { begin_ref_string_entries } from "./utils/ref_string_args.ts";
import {
	NUM_REG_ARGS,
	overflow_placeholder,
	patch_overflow_placeholders,
} from "./utils/stack_args.ts";
import {
	frame_reservation,
	allocate_stack_space,
	emit_promoted_load,
	emit_return_pair_restore,
	emit_return_pair_save,
} from "./utils/stack_var.ts";
import { emit_deref_var_address, emit_var_address, is_local_ref_var } from "./utils/stack_var.ts";
import { emit_string_global_frees } from "./utils/string_global.ts";
import { get_enum_sret_size, get_field_offset, get_struct_size } from "./utils/struct_layout.ts";
import { value_number_loops, type VnPlan } from "./value_number.ts";

let label_counter = 0;

export function reset_label_counter() {
	label_counter = 0;
}

function peephole_optimize(code: string): string {
	// Each condition's exact negation, for fusing a `beq` (branch when the
	// cset produced 0). `mi`/`pl` matter: a float `<` materializes as
	// `cset x0, mi` (map_float_cmp), and a `switch` case tests it with
	// `cmp x0, #0; beq`. A condition missing here is left unfused — never
	// guessed.
	const conditions: Record<string, string> = {
		eq: "ne",
		ne: "eq",
		gt: "le",
		ge: "lt",
		lt: "ge",
		le: "gt",
		hi: "ls",
		hs: "lo",
		lo: "hs",
		ls: "hi",
		cs: "cc",
		cc: "cs",
		mi: "pl",
		pl: "mi",
		vs: "vc",
		vc: "vs",
	};

	let lines = code.split("\n");

	// Pass 1: cset + cmp #0 + b.eq/b.ne → direct conditional branch
	{
		const out: string[] = [];
		for (let i = 0; i < lines.length; i++) {
			if (lines[i].trim() === "") {
				out.push(lines[i]);
				continue;
			}
			const cset_match = lines[i].match(/^(\s*)cset x0, (\w+)\s*$/);
			if (cset_match && conditions[cset_match[2]]) {
				let j = i + 1;
				while (j < lines.length && lines[j].trim() === "") j++;
				if (j < lines.length) {
					const cmp_match = lines[j].match(/^(\s*)cmp x0, #0\s*$/);
					if (cmp_match) {
						let k = j + 1;
						while (k < lines.length && lines[k].trim() === "") k++;
						if (k < lines.length) {
							const branch_match = lines[k].match(/^(\s*)b(eq|ne)\s+(\S+)\s*$/);
							if (branch_match) {
								const indent = cset_match[1];
								const cond = cset_match[2];
								const branch_cond = branch_match[2];
								const label = branch_match[3];
								if (branch_cond === "eq") {
									out.push(`${indent}b.${conditions[cond]} ${label}`);
								} else {
									out.push(`${indent}b.${cond} ${label}`);
								}
								i = k;
								continue;
							}
						}
					}
				}
			}
			out.push(lines[i]);
		}
		lines = out;
	}

	// Pass 2: eliminate immediately-adjacent str xN, [sp, #-16]! / ldr xN, [sp], #16
	// A push immediately followed by a pop of the same register is unconditionally a
	// no-op (sp unchanged, register unchanged). Only matches when no instructions
	// separate them (blank lines are OK). This removes the redundant spill/reload
	// that the assignment and declaration codegen inserts between computing a
	// value and storing it to a register-allocated variable.
	{
		const out: string[] = [];
		for (let i = 0; i < lines.length; i++) {
			const push_match = lines[i].match(/^\s*str (x\d+|d\d+), \[sp, #-16\]!\s*$/);
			if (push_match) {
				const reg = push_match[1];
				let j = i + 1;
				while (j < lines.length && lines[j].trim() === "") j++;
				if (j < lines.length) {
					const esc_reg = reg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
					const pop_re = new RegExp(`^\\s*ldr ${esc_reg}, \\[sp\\], #16\\s*$`);
					if (pop_re.test(lines[j])) {
						i = j;
						continue;
					}
				}
			}
			out.push(lines[i]);
		}
		lines = out;
	}

	// Disabled - causes incorrect code generation for some patterns
	// {
	// 	const out: string[] = [];
	// 	for (let i = 0; i < lines.length; i++) {
	// 		const push_match = lines[i].match(/^(\s*)str x3, \[sp, #-16\]!\s*$/);
	// 		if (push_match) {
	// 			let j = i + 1;
	// 			let safe = true;
	// 			while (j < lines.length && !/^(\s*)ldr x3, \[sp\], #16\s*$/.test(lines[j])) {
	// 				const trimmed = lines[j].trim();
	// 				if (trimmed === "" || trimmed.startsWith("//")) {
	// 					j++;
	// 					continue;
	// 				}
	// 				if (/\bx3\b/.test(trimmed) || /\bsp\b/.test(trimmed)) {
	// 					safe = false;
	// 					break;
	// 				}
	// 				j++;
	// 			}
	// 			if (safe && j < lines.length && /^(\s*)ldr x3, \[sp\], #16\s*$/.test(lines[j])) {
	// 				i = j;
	// 				continue;
	// 			}
	// 		}
	// 		out.push(lines[i]);
	// 	}
	// 	lines.length = 0;
	// 	lines.push(...out);
	// }

	return lines.join("\n");
}

/**
 * `peephole_optimize` for a function that was emitted straight into the
 * shared code buffer (struct methods, trait methods, constructors and
 * destructors in build_struct_node), unlike a free function, which builds
 * into its own buffer and runs the pass on that. Only the text from the
 * function's `label:` line to the end is rewritten. Call it on the result
 * of the function's last whole-buffer patch, before its epilogue: the code
 * is already materialized there, so this adds no extra join of the chunk
 * buffer.
 */
export function peephole_function_body(code: string, label: string): string {
	const start = code.lastIndexOf(`\n${label}:\n`);
	if (start < 0) return code;
	return code.slice(0, start + 1) + peephole_optimize(code.slice(start + 1));
}

const VECTOR_SAVED_RE = /\b[vqdsb](8|9|1[0-5])\b/g;

/**
 * The callee-saved float registers a function's body names. The vector loops
 * (neon_emit.ts) and raw assembly use v8–v15 as scratch without claiming them,
 * and a caller may hold a float in d8–d15 across the call.
 */
function vector_saves(body: string): Set<string> {
	const regs = new Set<string>();
	for (const m of body.matchAll(VECTOR_SAVED_RE)) regs.add(`d${m[1]}`);
	return regs;
}

export default function build_function_node(node: FunctionNode, status: BuildStatus) {
	if (node.is_generic) return;
	if (node.body_skipped) {
		(status.skipped_labels ??= []).push(emission_label(node));
		return;
	}
	if (node.is_foreign) {
		if (status.function_return_label) {
			// Declared inside a function body: the adapter is a function of
			// its own, so it joins the hoisted nested definitions (after the
			// enclosing function's `ret`) — built inline, it landed mid-body
			// and its `ret` ended the enclosing function there.
			const outer_code = status.code;
			status.code = "";
			build_foreign(node, status);
			status.nested_functions = (status.nested_functions ?? "") + status.code;
			status.code = outer_code;
		} else {
			build_foreign(node, status);
		}
		return;
	}
	if (check_c_fallback(node, undefined, status)) return;
	// Accumulator tail-recursion elimination builds a rewritten copy (the
	// original AST is shared with the C build).
	// A trace counts the calls that rewrite would remove.
	if (!status.trace) node = accumulator_tre(node) ?? node;

	const old_function_name = status.current_function_name;
	status.current_function_name = emission_label(node);
	// The body's own FunctionNode (its `ref out` return contract is read at
	// the return boundary — current_function_returns_borrow).
	const old_current_function = status.current_function;
	status.current_function = node;
	// Closures are only reachable through a descriptor, so their string
	// returns must be uniformly heap-owned (build_return_node normalizes
	// borrows when this is set). Save/restore around the body build.
	const old_is_closure = status.current_function_is_closure;
	status.current_function_is_closure = !!node.is_closure;
	// The nursery_stack depth at body-entry: a `return` inside this body may
	// only route through enclosing async nurseries at or above this depth
	// (ids below belong to an OUTER function's frame — e.g. this is a lambda
	// defined inside an `async { }` block, whose stack id leaks into this
	// build for lexical spawn captures).
	status.function_nursery_depth = status.nursery_stack?.length ?? 0;

	const old_scoped_declarations = status.scoped_declarations;
	status.scoped_declarations = [];
	// A nested function (a lambda inside a loop body) starts with no outer
	// frames: a return in it must not destroy the enclosing function's
	// locals, as build_inline_method already ensures.
	const old_outer_scope_declarations = status.outer_scope_declarations;
	status.outer_scope_declarations = [];
	status.last_result_is_heap = false;

	// heap_strings / heap_string_arrays / heap_class_arrays are GLOBAL
	// structures that mark_heap_string / array-anchor paths append to. They
	// must be reset per function, or names marked by an EARLIER function leak
	// into a LATER function's scope-exit cleanup (which frees any local whose
	// name is in the set) — the canonical System build exposes this,
	// double-freeing unrelated locals (an int named `v`, an Array<char>
	// `letters`) after some other function marked the same name. Save/restore
	// so each function sees only its own marks.
	const old_heap_strings = status.heap_strings;
	status.heap_strings = new Set<string>();
	const old_partial_param_moves = status.partial_param_moves;
	status.partial_param_moves = undefined;
	// The string owns-flags are name-keyed frame offsets: one function's
	// entry for `b` would otherwise be reused by a later function's own `b`
	// — never allocated or zeroed in that frame, and an offset that may lie
	// outside it (over the saved x29/x30).
	const old_string_owns_flags = status.string_owns_flags;
	status.string_owns_flags = undefined;
	const old_heap_string_arrays = status.heap_string_arrays;
	status.heap_string_arrays = undefined;
	const old_heap_owned_string_arrays = status.heap_owned_string_arrays;
	status.heap_owned_string_arrays = undefined;
	const old_heap_class_arrays = status.heap_class_arrays;
	status.heap_class_arrays = undefined;
	const old_heap_array_vars = status.heap_array_vars;
	status.heap_array_vars = undefined;
	const old_owned_array_params = status.owned_array_params;
	status.owned_array_params = undefined;
	// heap_string_fields ("var.field" records) is name-keyed like the sets
	// above: a record a callee added for its `ref` param would leak into a
	// LATER function's build — a same-named local of an unrelated struct
	// would free a field holding rodata at its scope exit (invalid free).
	// Records cross the call boundary only deliberately, via the call-site
	// ref-param write transfer (scan_ref_param_string_field_writes).
	const old_heap_string_fields = status.heap_string_fields;
	status.heap_string_fields = undefined;

	// heap_cleanup_stack holds the per-scope heap anchor slots (class
	// instances, mv temporaries). Like heap_strings, it must be isolated
	// per function: a lambda's return-path cleanup iterates the whole stack,
	// and without a function boundary it would reclaim the ENCLOSING
	// function's anchors from inside the lambda (double-free). The function's
	// own body block pushes its frame from this empty base.
	const old_heap_cleanup_stack = status.heap_cleanup_stack;
	status.heap_cleanup_stack = undefined;

	// trait_class_frames is scope-keyed per body and must not leak across
	// functions for the same reason: a trait-typed local named `v` in one
	// function (e.g. the monomorphized List<Trait>.copy from the core
	// library) otherwise makes a LATER function's unrelated local named `v`
	// dispatch-reclaim through Trait_destroy.
	const old_trait_class_frames = status.trait_class_frames;
	status.trait_class_frames = undefined;

	const old_moved: Set<string> | undefined = status.moved;
	(status.moved as Set<string> | undefined) = undefined;
	const old_mv_owns_flag = status.mv_owns_flag;
	status.mv_owns_flag = undefined;
	// The remaining name-keyed ownership trackers, for the same reason as
	// heap_strings above: a tuple local `a` whose string fields one function
	// recorded as heap-owned made a LATER function's unrelated `a` free its
	// fields at scope exit (a free of rodata, or of a scalar slot).
	const old_heap_string_tuple_fields = status.heap_string_tuple_fields;
	status.heap_string_tuple_fields = undefined;
	const old_tuple_pending_field_strdups = status.tuple_pending_field_strdups;
	status.tuple_pending_field_strdups = undefined;
	const old_heap_struct_arrays = status.heap_struct_arrays;
	status.heap_struct_arrays = undefined;
	const old_heap_nested_array_types = status.heap_nested_array_types;
	status.heap_nested_array_types = undefined;
	const old_stack_buffer_arrays = status.stack_buffer_arrays;
	status.stack_buffer_arrays = undefined;

	// Access-staging pins are per-function (prologue patching shifts code
	// positions at function exit — ASM_PLAN_3 tranche L).
	status.access_pins = undefined;
	status.forwarded_param_inits = undefined;

	const param_regs = ["x0", "x1", "x2", "x3", "x4", "x5", "x6", "x7"];

	const old_return_label = status.function_return_label;
	const return_label = `.return_${label_counter}`;
	const keep_prefix = `.Lkeep_${label_counter}`;
	label_counter++;
	status.function_return_label = return_label;

	// A function built while another function's body is open is NESTED —
	// INCLUDING a `main`. The parse_with_imports test harness wraps user
	// programs in `pub func main = () { ... }`, so a pasted full program
	// redeclares `main` inside the wrapper. Nesting used to exclude `main`,
	// which emitted the nested main's prologue/epilogue INLINE in the
	// enclosing body and re-emitted the global `_main` label — clang rejects
	// the duplicate symbol, and the enclosing main's epilogue sat unreachable
	// after the nested `ret`. A nested main is an ordinary function under its
	// uniquified `label_name` (emission_label); only the top-level main is
	// the process entry point.
	const is_nested = !!old_return_label;
	const is_entry_main = node.name === "main" && !is_nested;
	const old_entry_main_body = status.entry_main_body;
	status.entry_main_body = is_entry_main;

	// EVERY function body builds into a fresh buffer (the nested path always
	// did; the quadratic-fix makes it universal). Per-function isolation keeps
	// the exit passes (peephole split/join, placeholder patching, prologue
	// splices) and the emitter's newline guards O(function) instead of
	// O(accumulated file) — the whole-file scans made builds quadratic.
	// The body rejoins the outer text with a single O(1) rope append.
	const old_code = status.code;
	const old_local_data_labels = status.local_data_labels;
	status.local_data_labels = undefined;
	// The pooled data too, for a nested function (a lambda in the body): it
	// flushes its own data into its text, which must not carry the enclosing
	// function's pending data — that is renamed (rename_local_data_labels)
	// only when the enclosing function finishes. A top-level function keeps
	// flushing whatever is pending (constructors built outside this pool
	// into it).
	const old_function_data = is_nested ? status.function_data : undefined;
	if (is_nested) status.function_data = undefined;
	status.code = "";

	// A `view T` return is a (ptr, len) pair in x0/x1 — never a sret struct,
	// even when the element T is itself a struct. Exclude views here so a
	// `view User` slice return isn't misclassified as a struct return.
	// An ARRAY-typed return (`out Array<T>`) is a heap buffer POINTER in x0 —
	// never sret, even when the element type is a struct.
	// First, normalize a generic-annotated return type (`Wrapper<List<int>>`)
	// to its mono struct form — layout/size resolution below keys on
	// `.name`, which would otherwise hit the bare generic (type-param fields
	// have no concrete size).
	node.return_type = resolve_mono_type(node.return_type, status);
	// An enum-with-data return also uses sret: a plain x0 return hands the
	// caller a pointer into THIS function's frame, which dies at `ret` —
	// any intervening call on the caller's side would clobber the bytes.
	// An enum-with-data return also uses sret: a plain x0 return hands the
	// caller a pointer into THIS function's frame, which dies at `ret` —
	// any intervening call on the caller's side would clobber the bytes.
	// A `ptr T` return is a bare machine word in x0 — never sret, even when
	// the pointee T is a struct (the element-borrow primitive,
	// docs/HANDLERS.md Stage 4, returns exactly this shape).
	const return_struct =
		!node.return_type.is_view &&
		!node.return_type.is_array &&
		!node.return_type.is_pointer &&
		(!!structs_named(status.structs, node.return_type.name).find(
			(s) => !s.is_simple_type && !s.is_class,
		) ||
			get_enum_sret_size(node.return_type.name, status) !== undefined);
	// A nullable SCALAR return (`out int?`) also rides the x8 sret buffer:
	// the callee must hand back BOTH the value and its companion `_has` flag,
	// which a single x0 return cannot carry.
	const nullable_scalar_ret =
		is_nullable_scalar_type(node.return_type, status) && !node.return_type.is_ref;
	const uses_sret = return_struct || nullable_scalar_ret;
	// Save the ENCLOSING function's sret state: a nested function (e.g. a
	// lambda closure built while evaluating a ctor argument) is built through
	// here, and its own sret setup must not leak into — nor be discarded in
	// favour of — the enclosing body. Without the restore a nested build left
	// `struct_return_buffer` undefined for the caller, so a value-struct ctor
	// in an `out`-returning function lost its sret destination and emitted
	// `add x0, x29, #undefined`.
	const old_struct_return_buffer = status.struct_return_buffer;
	const old_return_buffer_stack_offset = status.return_buffer_stack_offset;
	const old_function_return_type = status.function_return_type;
	status.struct_return_buffer = uses_sret ? "x8" : undefined;
	status.function_return_type = node.return_type;
	const old_stack_size = status.stack_size;
	const old_stack_offsets = status.stack_offsets;
	// This body's folded-string labels shadow the caller's only while it builds.
	const old_string_literal_labels = status.string_literal_labels;
	status.string_literal_labels = new Map(old_string_literal_labels ?? []);
	status.stack_size = 0;
	status.stack_offsets = new Map();

	const has_body = node.has_body && node.statements.length > 0;
	// A closure target (an unnamed lambda — CLOSURE.md) carries the
	// hidden env parameter in the FIRST ABI slot (x0); the visible params
	// start one slot later. Capture-free in Phase 1, so the env register is
	// never read.
	const closure_slot_offset = (node as unknown as { is_closure?: boolean }).is_closure ? 1 : 0;

	const callee_saved = ["x19", "x20", "x21", "x22"];
	const callee_map = new Map<string, string>();
	const callee_param_slots = new Map<string, number>();
	let callee_idx = 0;

	emit_asm(status, `.p2align 2\n`);
	if (is_entry_main) {
		emit_asm(status, `.globl _main\n`);
	}
	// Make user functions visible to the companion C file (spawn trampolines
	// call user functions defined in assembly). On macOS, C symbols have a
	// leading _ prefix, so we define both the bare label (for bl references
	// from other assembly) and the _-prefixed label (for C linkage). A
	// nested function emits under its uniquified label_name (siblings
	// sharing a source name, or mono clones of one generic parent, must not
	// collide); top-level functions keep their own name.
	const label_name = emission_label(node);
	trace_function(status, label_name, node.name, node.is_library);
	if (is_entry_main) {
		emit_asm(status, `_main:\n`);
	} else {
		emit_asm(status, `.globl ${label_name}\n`);
		emit_asm(status, `${label_name}:\n`);
		if (status.platform !== "windows") {
			emit_asm(status, `.globl _${label_name}\n`);
			emit_asm(status, `_${label_name} = ${label_name}\n`);
		}
		if (has_body)
			emit_function_facts(
				node.params,
				node.return_type,
				uses_sret,
				label_name,
				closure_slot_offset,
				status,
			);
	}
	const debug_outer_function = enter_asm_function(
		status.debug,
		is_entry_main ? "_main" : label_name,
		node.name || label_name,
		node.start,
		node.params,
	);
	emit_asm(status, `stp x29, x30, [sp, #-16]!\n`);

	const is_main_with_init =
		is_entry_main && has_body && node.params.length > 0 && node.params[0].type.name === "Init";
	let init_struct_size = 0;
	if (is_main_with_init) {
		const vt_size = 8;
		const argc_offset = vt_size;
		const args_offset = vt_size + 8;
		const args_count = 16;
		// `is_tty` (bool, 1 byte) is the last Init field, after the fat
		// `string[16] args` array, stored INLINE like every fixed-array field
		// (16×16-byte {ptr, len} elements, no length prefix — the fallback
		// below keeps the historical 264). Resolve its offset and the total struct
		// size from the layout helpers so this stays correct if the struct
		// changes, and round the frame up to 16 for AAPCS64 alignment.
		const is_tty_offset = get_field_offset("Init", "is_tty", status) || args_offset + 264;
		init_struct_size = Math.ceil((get_struct_size("Init", status) || is_tty_offset + 1) / 16) * 16;
		// `argv` (every argument, an Array<string>: a length, then the fat
		// {ptr, len} elements) is one heap block of (argc + 1) * 16 bytes that
		// lives as long as the process, like the strings it points at. Not in
		// main's frame: storing a frame address would make the optimizer treat
		// main's locals as reachable through any pointer (asm_frame_escape).
		// aligned_alloc, because audit builds count malloc as the program's own.
		const argv_offset = get_field_offset("Init", "argv", status);
		// The word above the struct keeps the caller's x20 while the loop below
		// uses it.
		const x20_offset = init_struct_size;
		init_struct_size += 16;
		emit_asm(status, `sub sp, sp, #${init_struct_size}\n`);
		emit_asm(status, `str x0, [sp, #${argc_offset}]\n`);
		emit_asm(status, `str x20, [sp, #${x20_offset}]\n`);
		emit_asm(status, `mov x20, x1\n`);
		emit_asm(status, `add x1, x0, #1\n`);
		emit_asm(status, `lsl x1, x1, #4\n`);
		emit_asm(status, `mov x0, #16\n`);
		emit_asm(status, `bl _aligned_alloc\n`);
		emit_asm(status, `ldr x3, [sp, #${argc_offset}]\n`);
		emit_asm(status, `str x3, [x0]\n`);
		emit_asm(status, `str x0, [sp, #${argv_offset}]\n`);
		// Static storage points at the block too: main's frame is gone when
		// `leaks` looks, and nothing frees the block before then.
		status.function_data = `${status.function_data ?? ""}.data\n.p2align 3\n_init_argv_block: .quad 0\n.text\n`;
		emit_asm(status, `adr x3, _init_argv_block\n`);
		emit_asm(status, `str x0, [x3]\n`);
		// Every slot starts as the empty string, so the slots past argc read
		// as "" (a `for s of init.args` walks all 16) instead of stack garbage.
		// The "" comes from the string-literal pool (data in the function
		// body would split it for every reader of the emitted code).
		const empty_label = "_str_init_empty";
		status.strings!.set(empty_label, '""');
		emit_asm(status, `adr x5, ${empty_label}\n`);
		for (let k = 0; k < args_count; k++) {
			emit_asm(status, `stp x5, xzr, [sp, #${args_offset + k * 16}]\n`);
		}
		emit_asm(status, `mov x2, #0\n`);
		const loop_label = `.Linit_loop_${label_counter}`;
		const end_label = `.Linit_end_${label_counter}`;
		const next_label = `.Linit_next_${label_counter}`;
		label_counter++;
		emit_asm(status, `${loop_label}:\n`);
		emit_asm(status, `ldr x3, [sp, #${argc_offset}]\n`);
		emit_asm(status, `cmp x2, x3\n`);
		emit_asm(status, `b.ge ${end_label}\n`);
		// Copy argv[i] into the fat-string element {ptr, len} of `argv`, and of
		// `args` for the first 16 — the len half
		// is strlen(argv[i]) (argv strings are NUL-terminated C strings).
		// i (x2) and argv[i] are spilled across the strlen call; x20 (argv)
		// is callee-saved and survives it.
		emit_asm(status, `ldr x0, [x20, x2, lsl #3]\n`);
		emit_asm(status, `stp x2, x0, [sp, #-16]!\n`);
		emit_asm(status, `bl _strlen\n`);
		emit_asm(status, `ldp x2, x1, [sp], #16\n`);
		emit_asm(status, `ldr x4, [sp, #${argv_offset}]\n`);
		emit_asm(status, `add x4, x4, x2, lsl #4\n`);
		emit_asm(status, `stp x1, x0, [x4, #8]\n`);
		emit_asm(status, `cmp x2, #${args_count}\n`);
		emit_asm(status, `b.ge ${next_label}\n`);
		emit_asm(status, `mov x4, #${args_offset}\n`);
		emit_asm(status, `add x4, x4, x2, lsl #4\n`);
		emit_asm(status, `str x1, [sp, x4]\n`);
		emit_asm(status, `add x4, x4, #8\n`);
		emit_asm(status, `str x0, [sp, x4]\n`);
		emit_asm(status, `${next_label}:\n`);
		emit_asm(status, `add x2, x2, #1\n`);
		emit_asm(status, `b ${loop_label}\n`);
		emit_asm(status, `${end_label}:\n`);
		emit_asm(status, `ldr x20, [sp, #${x20_offset}]\n`);
		// `init.is_tty = isatty(1)` — whether stdout is a terminal, for
		// renderer selection. Done after the argv loop (x2/x3 are dead
		// here) and before any callee-saved param regs are live.
		emit_asm(status, `mov x0, #1\n`);
		emit_asm(status, `bl _isatty\n`);
		emit_asm(status, `strb w0, [sp, #${is_tty_offset}]\n`);
		emit_asm(status, `mov x0, sp\n`);
	}

	if (has_body) {
		// Track the AAPCS64 register slot index (variadic = 2 slots, array = 1,
		// everything else = 1). The previous loop used the raw params index,
		// which under-counted in the presence of a variadic param and so read
		// the wrong register for a struct param that followed one.
		let first_pass_slot = closure_slot_offset;
		for (let i = 0; i < node.params.length; i++) {
			const param = node.params[i];
			// Array-typed params (including variadic) hold a pointer, not a
			// struct value — don't classify them as struct params.
			if (param.is_variadic) {
				first_pass_slot += 2;
				continue;
			}
			if (param.type.is_array) {
				first_pass_slot += 1;
				continue;
			}
			// A fat `string` or `view T` param arrives as a (ptr, len)
			// REGISTER PAIR — two AAPCS64 slots. A nullable SCALAR param
			// (`int? x`) arrives as a (value, flag) pair — also two slots.
			// Neither is a by-address struct param (excluded from the
			// callee-saved pool; spilled to a 16-byte stack slot in the
			// second pass below). (`ref string` params are excluded — they
			// arrive as ONE slot holding &caller-storage, matching the
			// second pass's is_ref exclusion; without it the trailing
			// params' ABI slots shift by one and every callee reads them
			// one register too high.)
			if (param.type.is_view || (param.type.name === "string" && !param.type.is_ref)) {
				first_pass_slot += 2;
				continue;
			}
			if (is_nullable_scalar_type(param.type, status)) {
				first_pass_slot += 2;
				continue;
			}
			// A class param is a reference type (a heap pointer), but the body
			// accesses it as a pointer VALUE — so it still belongs in the
			// callee-saved register path (saved like a struct param and read
			// back as a value). Excluding it here would spill it to a stack
			// slot that the method-receiver load treats as a by-address struct
			// (address-of instead of load), corrupting class params. See
			// trait_dispatch / class-mv / memory-var-class-param tests.
			const is_struct_type = !!structs_named(status.structs, param.type.name).find(
				(s) => !s.is_simple_type,
			);
			// A trait-typed param arrives as a pointer to the concrete struct
			// (whose vtable lives at offset 0), so save it in a callee-saved
			// register like a struct param — trait-typed dispatch reads the
			// receiver pointer from there.
			const is_trait_type = !!status.traits.find((t) => t.name === param.type.name);
			const is_enum_with_data = !!(param.type.is_array
				? undefined
				: status.enums.find((e) => e.name === param.type.name && e.has_associated_data));
			if (
				(is_struct_type || is_trait_type || is_enum_with_data) &&
				callee_idx < callee_saved.length
			) {
				const saved_reg = callee_saved[callee_idx++];
				emit_asm(status, `str ${saved_reg}, [sp, #-16]!\n`);
				if (first_pass_slot < NUM_REG_ARGS) {
					emit_asm(status, `mov ${saved_reg}, ${param_regs[first_pass_slot]}\n`);
				} else {
					// Overflow: this arg arrived in the caller's outgoing stack
					// area. After the push above, sp = caller_sp - 16 -
					// 16*callee_idx, so the k-th stack arg (slot 8+k) lives at
					// [sp, #(16 + 16*callee_idx + k*8)].
					const k = first_pass_slot - NUM_REG_ARGS;
					emit_asm(status, `ldr ${saved_reg}, [sp, #${16 + 16 * callee_idx + k * 8}]\n`);
				}
				callee_map.set(param.name, saved_reg);
				callee_param_slots.set(param.name, first_pass_slot);
			}
			first_pass_slot++;
		}
	}

	const stack_placeholder = `STACK_SIZE_${label_name}`;
	emit_asm(status, `sub sp, sp, #${stack_placeholder}\n`);
	emit_asm(status, `mov x29, sp\n`);

	if (uses_sret) {
		const return_buffer_stack_offset = allocate_stack_space(status, 8, 8);
		emit_asm(status, `str x8, [x29, #${return_buffer_stack_offset}]\n`);
		status.return_buffer_stack_offset = return_buffer_stack_offset;
	}

	// A capturing lambda (docs/CLOSURE.md Phase 2): park the hidden env
	// parameter (x0) in a frame slot and record each capture's field offset
	// (8 bytes each, scalar captures). Body reads of a captured name load the
	// env from the slot and the field from the env. Saved/restored with the
	// other per-function state so nested lambdas can't leak their map.
	const old_closure_env_slot = status.closure_env_slot;
	const old_closure_env_offsets = status.closure_env_offsets;
	if (node.is_closure && node.captures?.length) {
		const env_slot = allocate_stack_space(status, 8, 8);
		emit_asm(status, `str x0, [x29, #${env_slot}]\n`);
		status.closure_env_slot = env_slot;
		status.closure_env_offsets = closure_env_layout_a64(node, status).offsets;
		// A captured CLASS-BACKED trait reference is a pointer to the heap
		// instance; register it so vtable dispatch dereferences the env field
		// (trait_class_for) exactly like a trait-typed local (CLOSURE.md
		// Phase 2c).
		for (const cap of node.captures) {
			if (status.traits.find((t) => t.name === cap.type.name)) {
				set_trait_class_local(status, cap.name, cap.type.name);
			}
		}
	} else {
		status.closure_env_slot = undefined;
		status.closure_env_offsets = undefined;
	}

	// Save the enclosing function's param-tracking sets so a nested function
	// build doesn't leak its params into the enclosing scope's statement
	// phase (e.g. a nested `ref Nursery pool` colliding with a same-named
	// local in the enclosing body). Restored after the body is built.
	const old_function_param_regs = status.function_param_regs;
	const old_function_param_vars = status.function_param_vars;
	const old_function_array_params = status.function_array_params;
	const old_function_ref_params = status.function_ref_params;
	const old_ref_slot_vars = status.ref_slot_vars;
	const old_ref_class_slots = status.ref_class_slots;
	const old_struct_param_slots = status.function_struct_param_slots;
	const old_function_param_types = status.function_param_types;
	const old_function_local_types = status.function_local_types;
	// variable_types is a per-body NAME→Type map for bare-identifier typing.
	// Scope it to THIS body like the maps above: a flat map shared across
	// function builds let a previous function's local (`view string v` in
	// some library method) answer this body's lookup and mis-type a
	// same-named scalar. Declarations register into the fresh map; the
	// enclosing body's map returns on the way out.
	const old_variable_types = status.variable_types;
	status.function_param_regs = new Map();
	status.function_param_vars = new Set();
	status.function_array_params = new Set();
	status.function_ref_params = new Set();
	status.ref_slot_vars = new Set();
	status.ref_class_slots = new Map();
	const old_ref_trait_slots = status.ref_trait_slots;
	const old_ref_trait_param_traits = status.ref_trait_param_traits;
	status.ref_trait_slots = new Map();
	status.ref_trait_param_traits = new Map();
	status.function_struct_param_slots = new Set();
	status.function_param_types = new Map();
	status.function_local_types = new Map();
	status.variable_types = new Map();
	const old_variadic_params_aarch64 = status.function_variadic_params;
	const old_view_params = status.function_view_params;
	status.function_variadic_params = new Set();
	status.function_view_params = new Set();
	status.moved_class_params = new Map();

	// Save moved class param values for cleanup at return
	let moved_param_save_slots: Map<
		string,
		{
			offset: number;
			type_name: string;
			type_args?: Type[];
			is_nullable?: boolean;
			/** Set for a `mv` param of a mv VALUE-struct type: the slot
			 *  holds the ADDRESS of the caller's storage, so the return path
			 *  runs `<T>_destroy` on it (the fields' owned resources) and never
			 *  frees the storage itself. */
			value_struct_destroy_name?: string;
			/** Set for a `mv ...T` pack of owning value structs: the slot
			 *  holds the pack's element pointer and `len_offset` its length;
			 *  the return path destroys every element in place. */
			variadic_elem?: StructNode;
			/** Set for a `mv ...Trait` pack: each element is a heap box or
			 *  instance, destroyed through the trait and freed at exit. */
			variadic_trait?: string;
			len_offset?: number;
		}
	> = new Map();

	// Whole-function register allocation (phase 4): reserve callee-saved
	// registers for the body's hottest scalar locals AND params before
	// building the prologue's param spills, so a promoted param initializes
	// its register directly instead of spilling (and every later access is
	// register-resident with no loop brackets). Seeding
	// `callee_saved_regs_used` first also keeps loop promotion and Buffer
	// data-pointer caches off these registers. Snapshot the enclosing state so
	// a nested function build (a `func` statement inside this body) can't leak
	// its own bindings into ours — or clobber our claimed-register set.
	const old_register_allocations = status.register_allocations;
	const old_nir_site_allocs = status.nir_site_allocs;
	const old_callee_saved_regs = status.callee_saved_regs_used;
	const old_nir_caller_claimed = status.nir_caller_saved_claimed;
	// ONE canonical lowering per function (phase 4 stage 2): the NIR drives
	// both the promotion planner here and the emission path below via
	// `status.nir_emit_ctx`.
	const nir: NirFunction | undefined = has_body ? lower_function(node) : undefined;
	if (nir && nir.unknown_kinds.size > 0) {
		// Lowering is total over the checked AST — a residual kind is a
		// compiler bug, not user error. Fail loudly instead of silently
		// re-walking the AST (the whole-function fallback is retired).
		throw new Error(
			`NIR lowering gap in ${node.name || label_name}: ${[...nir.unknown_kinds].join(", ")}`,
		);
	}
	// Tranche M (ASM_PLAN_3): loop value numbering runs BETWEEN lowering and
	// the register plan, so the allocator sees the hoisted temps' traffic
	// (the plan computed here is the plan the emitter below will honor —
	// both run the same deterministic rewrite). The AST splices ride the
	// body build and are undone right after it (the AST is shared with the
	// C backend and re-lowered per inline expansion).
	let vn: VnPlan | undefined;
	let plan_nir: NirFunction | undefined = nir;
	if (nir) {
		vn = value_number_loops(nir.body, node.statements, status, true);
		if (vn.stmts !== nir.body) plan_nir = { ...nir, body: vn.stmts as NirStmt[] };
	}
	// Tranche G stage 1 (ASM_PLAN_2): when the NIR-level allocator is
	// enabled it replaces the legacy pass entirely — statement-granularity
	// liveness, interference sharing, caller-saved ext pool for
	// call-free-contained int ranges. Off (default) keeps the legacy
	// expressions verbatim: byte-identical output.
	let fn_allocs: Map<string, string> | undefined;
	let fn_callee_saved: Set<string> | undefined;
	// Vector-scratch clobber set (value-level lane allocator): loops whose
	// bodies contain a vector-plannable loop — their bracket promotions must
	// keep off the NEON pin pool (x11-x15). Published on status for the
	// loop builders' promotion decisions (see build_while_loop_node).
	if (plan_nir) {
		status.vector_scratch_loops = collect_vector_scratch_loops(plan_nir.body, status);
	}
	if (nir) {
		if (nir_regalloc_enabled()) {
			// status rides along for the field-pair SLP hint scan (ASM_PLAN_4).
			const plan = plan_nir_registers(node, plan_nir!, {
				status,
				vector_loops: status.vector_scratch_loops,
			});
			// Stage 3: split plain-name bindings (live from function entry —
			// the prologue initializes params into them) from decl-site
			// bindings (the emitter binds those at each declare site, so
			// same-named locals in sibling scopes never fight over one map
			// entry). allocs carries both for the invariant tests; only the
			// plain half installs here.
			const plain = new Map<string, string>();
			const site_table = new Map<string, { name: string; reg: string }>();
			for (const [key, reg] of plan.allocs) {
				const site = plan.sites.get(key);
				if (site) site_table.set(key, site);
				else plain.set(key, reg);
			}
			fn_allocs = plain;
			status.nir_site_allocs = site_table.size > 0 ? site_table : undefined;
			// Always defined under the new pass (possibly empty): the
			// caller-saved ext regs must never ride the prologue's save set.
			fn_callee_saved = plan.callee_saved;
			// Interference facts so loop promotion shares function-claimed
			// registers when its candidates provably never overlap them.
			status.nir_alloc_shared = {
				adj: plan.adj,
				pinned: plan.pinned,
				source_keys: plan.source_keys,
			};
			// Caller-saved ext claims ride a set that SURVIVES inline
			// expansions (which clear register_allocations), so loop
			// promotion inside an inlined body can't reclaim one while a
			// variable is live across the expansion.
			status.nir_caller_saved_claimed = new Set(
				[...plan.allocs.values()].filter((r) => /^x1[2-5]$/.test(r)),
			);
			if (status.nir_caller_saved_claimed.size === 0) {
				status.nir_caller_saved_claimed = undefined;
			}
			// Field-pair SLP (ASM_PLAN_4): publish the plan's lane pairs —
			// the emission fuses consult the hints, and the reserved
			// v-registers fence the float-tree temp pool.
			publish_slp_pairs(plan.pairs, status);
			// Region-scoped pool claims (ASM_PLAN_5): the while-dispatch
			// bracket looks up this loop by its AST node.
			status.nir_region_free = new Map(
				plan.region_free.map((e) => [
					e.node,
					{
						pins: e.pins,
						vars: e.vars,
						inds: e.inds,
						receivers: e.receivers,
						scratch_ok: e.scratch_ok,
					},
				]),
			);
			if (status.nir_region_free.size === 0) status.nir_region_free = undefined;
			status.region_preseed = undefined;
			// Loop-carried registers (see the computation site): the
			// emit-side loop promotion refuses to claim or share these.
			status.nir_loop_carry_regs = plan.loop_carry_regs.size > 0 ? plan.loop_carry_regs : undefined;
		} else {
			fn_allocs = plan_function_promotions(node, plan_nir!);
			// Legacy pass has no decl-site table — clear any enclosing
			// function's so this body's declare keys can't resolve against it.
			status.nir_site_allocs = undefined;
			status.nir_region_free = undefined;
			status.region_preseed = undefined;
			status.nir_loop_carry_regs = undefined;
		}
	} else {
		// No body (no NIR): nothing of this function can bind; drop any
		// enclosing table for the duration of the build.
		status.nir_site_allocs = undefined;
	}
	status.register_allocations = fn_allocs && fn_allocs.size > 0 ? fn_allocs : undefined;
	status.callee_saved_regs_used =
		fn_callee_saved !== undefined
			? fn_callee_saved.size > 0
				? fn_callee_saved
				: undefined
			: fn_allocs && fn_allocs.size > 0
				? new Set(fn_allocs.values())
				: undefined;
	// Raw `#arch: aarch64` param-reload lines collected by the prologue below
	// (empty when there is no body); installed around the body build.
	let raw_reload_plan_lines: RawParamReloadLine[] = [];

	if (has_body) {
		let param_idx = closure_slot_offset;
		// Raw `#arch: aarch64` reload plan (see utils/raw_reload.ts): one
		// line per entry ABI register whose value the prologue parks
		// somewhere restorable. Overflow args (slot >= 8) never ride a
		// register at entry, so they get no entry.
		const raw_reloads: RawParamReloadLine[] = [];
		for (let i = 0; i < node.params.length; i++) {
			const param = node.params[i];
			// Recorded before the per-shape branches below (view/string spill
			// paths `continue` early) so loop promotion can resolve ANY param's
			// type — a float param must not fall into the ""→int pool default.
			status.function_param_types!.set(param.name, param.type);

			if (param.is_variadic) {
				status.function_variadic_params!.add(param.name);
				// Hidden _name_len param (takes a register slot before the array ptr)
				const len_offset = allocate_stack_space(status, 8, 8);
				status.stack_offsets!.set(`_${param.name}_len`, len_offset);
				if (param_idx < NUM_REG_ARGS) {
					const len_reg = param_regs[param_idx];
					emit_asm(status, `str ${len_reg}, [x29, #${len_offset}]\n`);
					raw_reloads.push({
						reg: len_reg,
						asm: `ldr ${len_reg}, [x29, #${len_offset}]`,
					});
				} else {
					const k = param_idx - NUM_REG_ARGS;
					emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(label_name, k)}]\n`);
					emit_asm(status, `str x9, [x29, #${len_offset}]\n`);
				}
				param_idx++;
			}

			// A `view T` param is a (ptr, len) pair: spill BOTH halves from
			// their two register slots (or the caller's outgoing stack area)
			// into a 16-byte local so `.length` / `.at` / forwarding read the
			// correct pair. Consumes two param register slots — matching the
			// call site's pair passing — so skip the generic single-slot
			// spill and the trailing param_idx++.
			if (param.type.is_view) {
				const offset = allocate_stack_space(status, 16, 16);
				status.stack_offsets!.set(param.name, offset);
				status.function_view_params!.add(param.name);
				// Each half comes from its own register slot, or from the
				// caller's outgoing stack area when its slot is past x7 (the
				// pair can straddle the boundary: ptr in x7, len at [sp]).
				for (const half of [0, 1] as const) {
					const p_slot = param_idx + half;
					if (p_slot < NUM_REG_ARGS) {
						emit_asm(status, `str ${param_regs[p_slot]}, [x29, #${offset + half * 8}]\n`);
						raw_reloads.push({
							reg: param_regs[p_slot],
							asm: `ldr ${param_regs[p_slot]}, [x29, #${offset + half * 8}]`,
						});
					} else {
						const k = p_slot - NUM_REG_ARGS;
						emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(label_name, k)}]\n`);
						emit_asm(status, `str x9, [x29, #${offset + half * 8}]\n`);
					}
				}
				param_idx += 2;
				continue;
			}

			// A nullable SCALAR param (`int? x`) arrives as a (value, flag)
			// register pair: spill the value half at its natural width and
			// the flag half as a full word into a sibling `<name>_has` slot.
			// The flag slot registers in stack_offsets exactly like a local's
			// companion flag, so reads (load_nullable_has) and writes work
			// unchanged. Consumes two param register slots.
			if (
				is_nullable_scalar_type(param.type, status) &&
				!param.type.is_ref &&
				!param.type.is_array
			) {
				const size = aarch64_size(param.type.name);
				const offset = allocate_stack_space(status, size, size);
				status.stack_offsets!.set(param.name, offset);
				const flag_offset = allocate_stack_space(status, 8, 8);
				status.stack_offsets!.set(has_flag_name(param.name), flag_offset);
				for (const half of [0, 1] as const) {
					const p_slot = param_idx + half;
					if (p_slot < NUM_REG_ARGS) {
						const reg = param_regs[p_slot];
						if (half === 0) {
							if (size === 1) {
								emit_asm(status, `strb ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
							} else if (size === 2) {
								emit_asm(status, `strh ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
							} else if (size === 4) {
								emit_asm(status, `str ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
							} else {
								emit_asm(status, `str ${reg}, [x29, #${offset}]\n`);
							}
							raw_reloads.push({
								reg,
								asm: raw_slot_reload_line(reg, offset, size),
							});
						} else {
							emit_asm(status, `str ${reg}, [x29, #${flag_offset}]\n`);
							raw_reloads.push({
								reg,
								asm: `ldr ${reg}, [x29, #${flag_offset}]`,
							});
						}
					} else {
						const k = p_slot - NUM_REG_ARGS;
						emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(label_name, k)}]\n`);
						if (half === 0) {
							if (size === 1) {
								emit_asm(status, `strb w9, [x29, #${offset}]\n`);
							} else if (size === 2) {
								emit_asm(status, `strh w9, [x29, #${offset}]\n`);
							} else if (size === 4) {
								emit_asm(status, `str w9, [x29, #${offset}]\n`);
							} else {
								emit_asm(status, `str x9, [x29, #${offset}]\n`);
							}
						} else {
							emit_asm(status, `str x9, [x29, #${flag_offset}]\n`);
						}
					}
				}
				param_idx += 2;
				if (param.declaration === "var") {
					status.function_param_vars.add(param.name);
				}
				continue;
			}

			// A fat `string` param is a (ptr, len) pair: spill BOTH halves
			// from their two register slots (or the caller's outgoing stack
			// area) into a 16-byte local — identical shape to `view T`.
			// Consumes two param register slots, so skip the generic
			// single-slot spill and the trailing param_idx++.
			// (`ref string` params are excluded — they arrive as ONE slot
			// holding &caller-storage; param.is_ref only covers `ref self`,
			// so test the TYPE's ref flag. String ARRAY params
			// (`Array<string>` / `string[]`, also typed name="string") are
			// excluded too — they arrive as ONE buffer-pointer slot.)
			if (
				param.type.name === "string" &&
				!param.type.is_view &&
				!param.type.is_ref &&
				!param.type.is_array
			) {
				const offset = allocate_stack_space(status, 16, 16);
				status.stack_offsets!.set(param.name, offset);
				for (const half of [0, 1] as const) {
					const p_slot = param_idx + half;
					if (p_slot < NUM_REG_ARGS) {
						emit_asm(status, `str ${param_regs[p_slot]}, [x29, #${offset + half * 8}]\n`);
						raw_reloads.push({
							reg: param_regs[p_slot],
							asm: `ldr ${param_regs[p_slot]}, [x29, #${offset + half * 8}]`,
						});
					} else {
						const k = p_slot - NUM_REG_ARGS;
						emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(label_name, k)}]\n`);
						emit_asm(status, `str x9, [x29, #${offset + half * 8}]\n`);
					}
				}
				param_idx += 2;
				if (param.declaration === "var") {
					status.function_param_vars.add(param.name);
				}
				continue;
			}

			if (callee_map.has(param.name)) {
				const reg = callee_map.get(param.name)!;
				status.function_param_regs.set(param.name, reg);
				const abi_slot = callee_param_slots.get(param.name);
				let reload_pushed = false;
				// A `ref` class param's register currently holds the ADDRESS of the
				// caller's pointer slot (the call site passes &slot so the callee
				// can reassign it). Field access expects the register to hold the
				// instance, so dereference once — and save &slot separately (in a
				// dedicated slot) for the reassignment write-back path.
				if (param.type.is_ref) {
					const is_class = !!structs_named(status.structs, param.type.name).find((s) => s.is_class);
					// A `ref` trait param is the same shape with a boxed-handle
					// slot: save &slot for the write-back, then deref the
					// register to the current handle (the instance pointer every
					// use site already expects).
					const is_trait = !!status.traits.find((t) => t.name === param.type.name);
					if (is_class || is_trait) {
						const ref_slot = allocate_stack_space(status, 8, 8);
						emit_asm(status, `str ${reg}, [x29, #${ref_slot}]\n`);
						emit_asm(status, `ldr ${reg}, [${reg}]\n`);
						if (is_class) {
							status.ref_class_slots?.set(param.name, ref_slot);
						} else {
							if (!status.ref_trait_slots) status.ref_trait_slots = new Map();
							status.ref_trait_slots.set(param.name, ref_slot);
							if (!status.ref_trait_param_traits) status.ref_trait_param_traits = new Map();
							status.ref_trait_param_traits.set(param.name, param.type.name!);
						}
						if (abi_slot !== undefined && abi_slot < NUM_REG_ARGS) {
							// The raw entry value is &caller-storage, not the
							// dereferenced instance — reload it from the saved
							// &slot, not from the (mutated) callee-saved register.
							const abi_reg = param_regs[abi_slot];
							raw_reloads.push({
								reg: abi_reg,
								asm: `ldr ${abi_reg}, [x29, #${ref_slot}]`,
							});
							reload_pushed = true;
						}
					}
				}
				if (!reload_pushed && abi_slot !== undefined && abi_slot < NUM_REG_ARGS) {
					const abi_reg = param_regs[abi_slot];
					// The parked callee-saved register still holds the entry
					// value (it is preserved across the function's own calls).
					raw_reloads.push({ reg: abi_reg, asm: `mov ${abi_reg}, ${reg}` });
				}
			} else {
				// A `ref T` param receives an 8-byte pointer to the caller's
				// storage regardless of T's size, so the local slot must always
				// be 8 bytes (spilling `ref bool` as `strb` truncates the
				// address). The element width only matters at the dereference.
				// A fixed-length array param is a pointer too: its type name
				// is the ELEMENT's, so a `uint32[16]` would otherwise spill
				// (and reload) its address as 32 bits.
				const is_ref = param.type.is_ref;
				const is_pointer = is_ref || !!param.type.is_array;
				const size = is_pointer ? 8 : aarch64_size(param.type.name);
				const offset = allocate_stack_space(status, size, is_pointer ? 8 : size);
				status.stack_offsets!.set(param.name, offset);
				// A struct/trait/enum-with-data/class param that missed the
				// callee-saved register pool still follows the by-address
				// convention: its slot holds the POINTER to the caller's
				// struct, not the inline value. Record it so emit_var_address
				// loads the pointer instead of taking the slot's address (a
				// double indirection that corrupts every consumer — forwarding,
				// field access, method calls). `ref` params are excluded: the
				// function_ref_params / is_local_ref_var mechanism already
				// dereferences their slots, and array params have their own
				// pointer conventions.
				if (!is_ref && !param.type.is_array && !param.is_variadic) {
					const spilled_is_structish =
						!!structs_named(status.structs, param.type.name).find((s) => !s.is_simple_type) ||
						!!status.traits.find((t) => t.name === param.type.name) ||
						!!(param.type.is_array
							? undefined
							: status.enums.find((e) => e.name === param.type.name && e.has_associated_data));
					if (spilled_is_structish) {
						status.function_struct_param_slots!.add(param.name);
					}
				}
				// Whole-function-promoted param: initialize the callee-saved
				// register instead of (or in addition to) spilling. 8-byte params
				// (int64/uint64, every float — floats ride an x param register as
				// raw bits) mv/load straight into the register and SKIP the
				// spill: the home slot stays dead until an eventual
				// emit_var_address flush. Sub-word params keep the spill and add a
				// width-aware load, so the register holds exactly the zero-extended
				// value a body read of the slot would produce.
				const promoted_reg = status.register_allocations?.get(param.name);
				const param_is_float = !is_pointer && ALL_FLOAT_TYPES.includes(param.type.name);
				if (param_idx < NUM_REG_ARGS) {
					const reg = param_regs[param_idx];
					if (promoted_reg && size === 8) {
						if (param_is_float) {
							emit_asm(status, `fmov ${promoted_reg}, ${reg}\n`);
							raw_reloads.push({ reg, asm: `fmov ${reg}, ${promoted_reg}` });
						} else {
							emit_asm(status, `mov ${promoted_reg}, ${reg}\n`);
							raw_reloads.push({ reg, asm: `mov ${reg}, ${promoted_reg}` });
						}
					} else {
						if (size === 1) {
							emit_asm(status, `strb ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
						} else if (size === 2) {
							emit_asm(status, `strh ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
						} else if (size === 4) {
							emit_asm(status, `str ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
						} else {
							emit_asm(status, `str ${reg}, [x29, #${offset}]\n`);
						}
						// The slot holds the entry value (sub-word spills store
						// the param's declared width; the matching load
						// zero-extends exactly like the emitters' slot reads).
						raw_reloads.push({
							reg,
							asm: raw_slot_reload_line(reg, offset, size),
						});
						if (promoted_reg) {
							emit_promoted_load(status, promoted_reg, offset, param.type.name);
						}
					}
				} else {
					// Overflow: arg arrived on the caller's stack. Load via x9
					// (caller-saved scratch — free at the prologue) and store
					// with the param's declared width so the local slot matches
					// what the register path would have produced.
					const k = param_idx - NUM_REG_ARGS;
					if (promoted_reg && size === 8) {
						emit_asm(
							status,
							`ldr ${promoted_reg}, [x29, #${overflow_placeholder(label_name, k)}]\n`,
						);
					} else {
						emit_asm(status, `ldr x9, [x29, #${overflow_placeholder(label_name, k)}]\n`);
						if (size === 1) {
							emit_asm(status, `strb w9, [x29, #${offset}]\n`);
						} else if (size === 2) {
							emit_asm(status, `strh w9, [x29, #${offset}]\n`);
						} else if (size === 4) {
							emit_asm(status, `str w9, [x29, #${offset}]\n`);
						} else {
							emit_asm(status, `str x9, [x29, #${offset}]\n`);
						}
						if (promoted_reg) {
							emit_promoted_load(status, promoted_reg, offset, param.type.name);
						}
					}
				}
			}
			param_idx++;

			if (param.declaration === "var") {
				status.function_param_vars.add(param.name);
			}
			// OWNED value-struct parameter (pass-by-value): the caller
			// materialized a uniformly heap-owned shell and passed its
			// address (the by-address convention). Register the param as
			// mutable (field writes proceed), seed its string-field records
			// (writes see old_was_heap and reclaim displaced buffers), and
			// push a cleanup decl so scope exit frees the surviving fields
			// through the shell pointer. String-only structs only: structs
			// with class/nested-mv fields keep by-address aliasing.
			//
			// The gates mirror the C callee seeding exactly — they must stay
			// in lockstep with the call-site materialization conditions:
			//   - free functions only (methods / mono container clones get
			//     slots by address for in-place access — seeding would free
			//     the container's storage at the method's exit);
			//   - NOT address-escaped (a func-typed binding invokes through
			//     a pointer with a BORROWED argument — e.g. a lambda passed
			//     to Buffer.modify must not free the slot's strings);
			//   - the callee is in the materializing registry (the pre-pass
			//     registered it; in split builds a library callee is not in
			//     the user-TU registry and keeps by-address aliasing).
			//
			// A `mv`-declared param of the same shape seeds TOO — the
			// TRANSFER row: the argument's string ownership moved into the
			// callee (callers stamped move_owned_param_indices drop their
			// records instead of freeing). The shell is the caller's stack
			// storage there, so only the fields are freed (never the case on
			// aarch64 — there is no owned_heap_shell concept).
			const is_free_function =
				(!node.scope || node.scope.node_type === "root" || node.scope.node_type === "func") &&
				// Structural method check (mono clones can have unset scope):
				// a self param means the receiver rides by address.
				!node.params.some((p) => p.is_self_param);
			const owned_value_param =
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
				is_free_function &&
				!node.address_escaped &&
				owned_value_param &&
				direct_string_fields(owned_value_param).length > 0 &&
				!(owned_value_param.traits ?? []).length &&
				!struct_needs_destroy(owned_value_param, status) &&
				// B1 full cutover: a DECLARED `mv struct` is never pbv —
				// bare params are read-only const borrows; the callee gate must
				// agree with the check side's stamp or it frees the caller's
				// storage.
				!owned_value_param.is_owning &&
				(status.normalized_struct_returners?.has(node.name) ||
					status.normalized_struct_returners?.has(label_name)) &&
				!status.func_address_taken?.has(node.name) &&
				!status.func_address_taken?.has(label_name)
			) {
				status.function_param_vars.add(param.name);
				const param_decl = new DeclarationNode(
					param.start,
					"private",
					"var",
					param.name,
					param.type,
				);
				param_decl.string_fields_via_pointer = true;
				status.scoped_declarations.push(param_decl);
				if (!status.heap_string_fields) status.heap_string_fields = new Set();
				for (const field of direct_string_fields(owned_value_param)) {
					status.heap_string_fields.add(`${param.name}.${field.name}`);
				}
			}
			if (param.type.is_array) {
				// An `Array<T>` parameter (parse-rewritten to `{name: T, is_array:
				// true}`) is a heap `struct Array_<T>*` pointer when the mono
				// `Array_<T>` struct exists (i.e. the type was instantiated — e.g.
				// by an `Array<T>.with(...)` call) — register it in
				// `heap_array_vars` so `.length`/`.at`/`.set` and for-loop
				// iteration use the struct layout (length at [ptr+0], data at
				// [ptr+8]). When the struct does NOT exist (the param is only used
				// for raw `for n of` iteration with a stack-array arg), keep the
				// raw `function_array_params` data-pointer layout. This mirrors
				// the C backend's build_parameter_node promotion, so the body and
				// the signature stay consistent. Variadic `...T` params are
				// excluded by the `is_variadic` guard.
				const arr_struct = !param.is_variadic
					? param.type.elem
						? `Array_${param.type.name}`
						: array_struct_name(param.type, status)
					: undefined;
				if (arr_struct) {
					if (!status.heap_array_vars) status.heap_array_vars = new Set();
					status.heap_array_vars.add(param.name);
					// A `mv Array<T>` param: the caller handed its buffer over
					// (and cleared its own slot), so the callee owns it like a
					// local — the scope-exit free reclaims it unless a move out
					// (a field store, a forwarded `mv`) cleared the param first.
					if (
						param.is_moved &&
						!param.type.is_ref &&
						!param.type.is_view &&
						param.type.storage_kind === "heap_array" &&
						!is_entry_main
					) {
						status.scoped_declarations.push(
							new DeclarationNode(param.start, "private", "var", param.name, param.type),
						);
						if (!status.owned_array_params) status.owned_array_params = new Map();
						status.owned_array_params.set(param.name, param.type);
					}
					// A NESTED param is a BORROW of the caller's heap outer
					// buffer — steer dispatch only. It must NOT join
					// `heap_nested_array_types`: the recursive row walk is a
					// cleanup path, and the caller owns the rows.
				} else {
					status.function_array_params!.add(param.name);
				}
			}
			// A `ref Array<T>` param is a single `struct Array_<T>*` (mutation is
			// in-place via `.set`, not write-back through a double pointer), so it
			// must NOT be registered in `function_ref_params` — that set steers the
			// access/value paths to treat the slot as a pointer-to-pointer
			// (`is_local_ref_var`), which would dereference the heap pointer as if
			// it were an address. Skip the ref registration when the param was
			// already claimed as a heap-array struct above.
			if (param.type.is_ref && !status.heap_array_vars?.has(param.name)) {
				status.function_ref_params!.add(param.name);
			}
		}

		// An sret return parks the caller's result buffer (x8) in its own slot
		// so the return path can reload it after the body's calls — a mid-body
		// raw block that stores through x8 needs the same reload.
		if (uses_sret && status.return_buffer_stack_offset !== undefined) {
			raw_reloads.push({
				reg: "x8",
				asm: `ldr x8, [x29, #${status.return_buffer_stack_offset}]`,
			});
		}
		raw_reload_plan_lines = raw_reloads;
	}

	const moved_before = new Set(status.moved ?? []);

	// Track moved class params for cleanup at return. This runs regardless of
	// whether the function has a body: a `mv Box x` param is owned by the
	// callee and must be reclaimed (with its #destroy + field destroys) even
	// when the body is empty. The incoming value is saved from whichever
	// register holds it at entry — the callee-saved register assigned during
	// the prologue, or the incoming param register when none was assigned.
	let pidx = 0;
	for (let i = 0; i < node.params.length; i++) {
		const param = node.params[i];
		if (param.is_variadic) pidx += 2;
		else if (param.type.is_array) pidx += 1;
		// Fat strings and views consume two AAPCS slots (pair ABI).
		else if (param.type.name === "string" || param.type.is_view) pidx += 2;
		if (param.is_variadic) {
			// A `mv ...T` pack: the callee owns every element (the caller
			// marked each donor moved). Save the element pointer for the
			// return path's per-element destroy loop.
			const elem_struct = moved_variadic_elem_struct(node, param, status);
			const elem_trait = elem_struct ? undefined : moved_variadic_elem_trait(node, param, status);
			const len_offset = status.stack_offsets!.get(`_${param.name}_len`);
			const reg = callee_map.get(param.name);
			const slot = status.stack_offsets!.get(param.name);
			if ((elem_struct || elem_trait) && len_offset !== undefined && (reg || slot !== undefined)) {
				let save_offset = slot;
				if (reg) {
					save_offset = allocate_stack_space(status, 8);
					emit_asm(status, `str ${reg}, [x29, #${save_offset}]\n`);
				}
				moved_param_save_slots.set(param.name, {
					offset: save_offset!,
					type_name: (elem_struct ?? elem_trait)!.name,
					variadic_elem: elem_struct,
					variadic_trait: elem_trait?.name,
					len_offset,
				});
			}
			pidx++;
			continue;
		}
		if (param.is_moved) {
			const is_class = !!structs_named(status.structs, param.type.name).find((s) => s.is_class);
			// A trait-typed value is a reference to a heap instance (a pointer
			// with a vtable), so `mv Trait` transfers ownership exactly like
			// `mv Class`: the callee reclaims it at exit through the trait's
			// `<Trait>_destroy` shim (emit_destroy_for_anchor_slot dispatches
			// traits polymorphically). Registering it in moved_class_params
			// also lets a forwarded `mv`/`return` recognize it.
			const is_trait = !!status.traits.find((t) => t.name === param.type.name);
			// A mv VALUE-struct param (`mv Box box`, Box a container
			// struct) rides by address — the caller's storage — so the callee
			// owns the CONTENTS. The return path runs the field destroys on
			// the saved address (reclaiming the fields' owned resources: a
			// container slab, nested mv fields — mirroring the C
			// backend's moved_value_struct_param scoped declaration).
			// `struct_needs_destroy` (NOT the auto form): string-only structs
			// are handled by the param record seeding/release above — the
			// narrow gate keeps the two regimes disjoint. Mono-resolved
			// lookup: a generic body's param can still carry the template
			// type, which is not in the struct table.
			const vstruct = !is_class && !is_trait ? resolve_struct_type(param.type, status) : undefined;
			const is_owning_value_struct =
				!!vstruct &&
				!vstruct.is_class &&
				!param.type.is_nullable &&
				// B1 full cutover: a string-only DECLARED-mv struct has no
				// `struct_needs_destroy` footprint (that gate excludes strings)
				// — but the transfer row makes the callee the field owner, so
				// the teardown fires for it too (the seeded records release
				// the string fields through the saved address at exit).
				(struct_needs_destroy(vstruct, status) ||
					(vstruct.is_owning && direct_string_fields(vstruct).length > 0));
			if (is_class || is_trait || is_owning_value_struct) {
				const reg = callee_map.get(param.name) ?? param_regs[pidx];
				if (is_class || is_trait) status.moved_class_params!.set(param.name, reg);
				const save_offset = allocate_stack_space(status, 8);
				emit_asm(status, `str ${reg}, [x29, #${save_offset}]\n`);
				moved_param_save_slots.set(param.name, {
					offset: save_offset,
					type_name: param.type.name,
					type_args: param.type.type_args,
					is_nullable: param.type.is_nullable,
					value_struct_destroy_name: is_owning_value_struct ? vstruct!.name : undefined,
				});
				// Seed the transferred string fields' records so the teardown's
				// release_heap_string_fields sees them. Safe even when the
				// destroy walk fires: emit_field_destroys SKIPS string fields
				// (they may be rodata literals), so the records are the only
				// reclaimer — a user `#destroy` owns the whole sequence and
				// records stay unseeded there.
				if (vstruct && !has_destroy(vstruct)) {
					if (!status.heap_string_fields) status.heap_string_fields = new Set();
					for (const field of direct_string_fields(vstruct)) {
						status.heap_string_fields.add(`${param.name}.${field.name}`);
					}
				}
			}
		}
		pidx++;
	}

	const old_force_heap = status.force_heap_strings;
	status.force_heap_strings = scan_force_heap_strings(node.statements, status.structs, node.params);
	const old_reassigned_vars = status.reassigned_vars;
	status.reassigned_vars = scan_reassigned_vars(node.statements);

	// Each function body starts with a fresh Buffer data-pointer cache so a
	// cache entry established while building an earlier function can't leak in
	// and produce a bogus "hit" that skips the data-pointer load.
	const old_buffer_data_cache = status.buffer_data_cache;
	status.buffer_data_cache = undefined;
	const old_array_ptr_cache = status.array_ptr_cache;
	status.array_ptr_cache = undefined;

	// NIR-driven emission: the ctx is published for EVERY function body (the
	// whole-function AST fallback is retired — emission dispatches through
	// emit_stmt_from_nir). `nir_emission_enabled()` is the per-statement
	// delegation toggle used by the byte-identity A/B tests. Restored after
	// the body so a nested function build hands ours back. Stage 4 (see
	// forward.ts) rewrites single-use forwards against the plan installed
	// above and reports write-only flag names; the prepared list (a fresh
	// spine when anything rewrote) is what gets published, not nir.body —
	// the shared lowering object stays untouched.
	const old_nir_ctx = status.nir_emit_ctx;
	if (plan_nir && nir_emission_enabled()) {
		const prepared = prepare_nir_forwarding(plan_nir.body, status, vn?.host_stmts);
		// Merge the value-numbering use sites with the forwarder's: the two
		// pass gates keep any single host from carrying overlapping splices,
		// so plain concatenation is enough.
		const use_sites = new Map(prepared.use_sites);
		if (vn && vn.use_sites.size > 0) {
			for (const [host, use] of vn.use_sites) {
				const existing = use_sites.get(host);
				if (existing) existing.splices.push(...use.splices);
				else use_sites.set(host, use);
			}
		}
		status.nir_emit_ctx = {
			stmts: prepared.stmts,
			ast: node.statements,
			write_only: prepared.write_only,
			use_sites,
			forward_defs: prepared.forward_defs,
			vn_temp_defs: vn?.temp_defs,
		};
	} else {
		status.nir_emit_ctx = undefined;
	}

	// Raw `#arch: aarch64` blocks spliced by this body reload their params
	// from the plan (a nested function build swaps in its own and the
	// finally below restores ours).
	const old_raw_param_reloads = status.raw_param_reloads;
	install_raw_reload_plan(status, raw_reload_plan_lines);

	// Entry-dup the ref-param string fields the body stores through
	// CONDITIONALLY (ref_param_entry_dup_fields) — mirrors the C backend:
	// `field = strdup(field)` at entry, recorded, makes the field heap-owned
	// on every path out of this function so the call-site record transfer is
	// sound (the allmark port's branch-store repro D leak).
	emit_ref_param_entry_dups(node, status);

	const end_ref_string_entries = begin_ref_string_entries(node, status);

	try {
		build_block_node(node, status);
	} finally {
		end_ref_string_entries();
		status.raw_param_reloads = old_raw_param_reloads;
		status.nir_emit_ctx = old_nir_ctx;
		vn?.undo();
	}

	status.buffer_data_cache = old_buffer_data_cache;
	status.array_ptr_cache = old_array_ptr_cache;
	status.force_heap_strings = old_force_heap;
	status.reassigned_vars = old_reassigned_vars;

	const loop_regs = new Set(status.callee_saved_regs_used);
	for (const reg of vector_saves(status.code)) loop_regs.add(reg);
	const loop_regs_used = [...loop_regs].sort();
	// Restore the ENCLOSING function's state (previously cleared to undefined,
	// which dropped an outer function's claimed registers when a nested
	// function was built mid-body — its prologue saves went missing).
	leave_asm_function(status.debug, debug_outer_function);
	status.callee_saved_regs_used = old_callee_saved_regs;
	status.register_allocations = old_register_allocations;
	status.nir_site_allocs = old_nir_site_allocs;
	status.nir_caller_saved_claimed = old_nir_caller_claimed;
	status.nir_alloc_shared = undefined;

	if (loop_regs_used.length > 0 && has_body) {
		const func_label = `${is_entry_main ? "_" : ""}${label_name}:`;
		const func_start = status.code.indexOf(func_label);
		const search_for = `sub sp, sp, #${stack_placeholder}`;
		const after_prologue = func_start !== -1 ? status.code.indexOf(search_for, func_start) : -1;
		if (after_prologue !== -1) {
			let saves = "";
			for (const reg of loop_regs_used) {
				saves += `str ${reg}, [sp, #-16]!\n`;
			}
			status.code =
				status.code.slice(0, after_prologue) + saves + status.code.slice(after_prologue);
		}
	}

	const moved_after = status.moved;
	const heap_after = status.heap_strings;
	if (moved_after) {
		for (const name of moved_after) {
			if (moved_before.has(name)) continue;
			if (heap_after?.has(name)) {
				if (!status.heap_returning_functions) status.heap_returning_functions = new Set();
				status.heap_returning_functions.add(label_name);
				break;
			}
		}
	}
	const return_is_class = structs_named(status.structs, node.return_type.name).some(
		(s) => s.is_class,
	);
	if (return_is_class) {
		if (!status.heap_returning_functions) status.heap_returning_functions = new Set();
		status.heap_returning_functions.add(label_name);
	}

	// Collapse the tail branch-to-next: the last statement's `b
	// .return_X` sits immediately before the label it targets. It used to
	// be the only work the `--release` text passes ever found — emitting
	// none makes `--release` a true no-op on aarch64 and debug output
	// identical to release. (Strip only the branch itself — the preceding
	// newline belongs to the last instruction.)
	const tail_branch = `b ${return_label}\n`;
	if (status.code.endsWith(tail_branch)) {
		status.code = status.code.slice(0, status.code.length - tail_branch.length);
	}
	emit_asm(status, `${return_label}:\n`);
	if (is_entry_main) {
		emit_string_global_frees(status);
		// In audit mode, call nomen_audit_check at main exit (linked from
		// audit_runtime.c). If the pool was used (spawn was emitted), shut
		// it down first so workers are joined and freed — otherwise the
		// pool's atexit handler runs after audit_check and the workers
		// array shows up as a false-positive leak. (Run before `mov x0, #0`
		// so the void audit_check doesn't clobber main's return value.)
		// Fibers: run anything still queued before the audit check (the
		// companion defines __nomen_fiber_drain_all as a global symbol).
		if (status.used_fibers) {
			emit_asm(status, `bl ___nomen_fiber_drain_all\n`);
			// Tear the netpoller down before the audit check (see the C backend).
			emit_asm(status, `bl ___nomen_io_shutdown\n`);
		}
		if (status.audit) {
			if (status.file_scope_c?.includes("__nomen_pool_submit")) {
				emit_asm(status, `bl ___nomen_pool_shutdown\n`);
			}
			emit_asm(status, `bl _nomen_audit_check\n`);
		}
		emit_asm(status, `mov x0, #0\n`);
	}

	// Reclaim moved class params: run #destroy + field destroys (which free
	// owned class fields) then free the instance itself. Skip params that were
	// moved out within the body. When the function returns a class, also skip a
	// param whose value is the return value — it is handed back to the caller.
	// The return value lives in x0 and the destroy/free calls clobber it, so
	// for ANY non-void return it is spilled across the reclaim and reloaded
	// afterwards (the equality guard is only meaningful for class returns,
	// where a returned instance may be the param itself).
	const moved_set = status.moved;
	if (moved_param_save_slots.size > 0 && !is_entry_main) {
		const need_guard = return_is_class;
		const need_save = !!node.return_type?.name;
		// A string return rides the (x0, x1) fat pair — save BOTH halves
		// around the reclaim calls. Any `bl` may clobber x1 (the allmark
		// port's Arena-chain destroy zeroed the caller's length half,
		// handing back a (ptr, 0) pair that printed fine via strlen but
		// failed every `.length`/`==` read).
		const returns_fat_pair = node.return_type?.name === "string" && !node.return_type.is_array;
		let return_save: number | undefined;
		if (need_guard || need_save) {
			return_save = allocate_stack_space(status, returns_fat_pair ? 16 : 8);
			if (returns_fat_pair) {
				emit_return_pair_save(status, return_save);
			} else {
				emit_asm(status, `str x0, [x29, #${return_save}]\n`);
			}
		}
		for (const [name, info] of moved_param_save_slots) {
			if (moved_set?.has(name)) continue;
			// A param whose ownership escapes into an outliving value (stored
			// into a container, forwarded, returned) is not the callee's to
			// free — mirrors the C backend's registration gate. A method call
			// on the param only counts when the callee may retain its receiver.
			if (moved_param_is_consumed(node, name, info.type_name, status.structs, status.traits))
				continue;
			if (need_guard) {
				emit_asm(status, `ldr x0, [x29, #${info.offset}]\n`);
				emit_asm(status, `ldr x1, [x29, #${return_save!}]\n`);
				emit_asm(status, `cmp x0, x1\n`);
				emit_asm(status, `beq ${keep_prefix}_${name}\n`);
			}
			if (info.variadic_elem || info.variadic_trait) {
				emit_moved_variadic_teardown(status, info as MovedVariadicSlot);
				continue;
			}
			if (info.value_struct_destroy_name) {
				// Owning value-struct param: the storage is the caller's (never
				// freed). Mirror emit_destroy_for_decl's LOCAL semantics: release
				// the recorded heap string fields first (the field walk skips
				// strings — they may be rodata literals), then destroy the
				// mv fields. A user `#destroy` owns the whole sequence —
				// `<T>_destroy` is the only call (it frees fields+strings).
				const vstruct = structs_named(status.structs, info.value_struct_destroy_name).at(0);
				release_heap_string_fields(status, name, info.value_struct_destroy_name);
				// A partial move (`mv p.field`) took some fields: free the rest.
				const moved_fields = param_partial_moves(status, name);
				if (vstruct && moved_fields) {
					emit_field_destroys(
						status,
						vstruct,
						name,
						undefined,
						undefined,
						// As `<T>_destroy_fields` (a finisher) or the plain field walk.
						has_destroy(vstruct) && owns_strings_uniformly(vstruct),
						moved_fields,
					);
				} else if (vstruct && has_destroy(vstruct)) {
					emit_asm(status, `ldr x0, [x29, #${info.offset}]\n`);
					emit_asm(status, `bl ${info.value_struct_destroy_name}_destroy\n`);
				} else if (vstruct) {
					emit_field_destroys(status, vstruct, name, undefined, undefined, false);
				}
				if (need_guard) {
					emit_asm(status, `${keep_prefix}_${name}:\n`);
				}
				continue;
			}
			emit_destroy_for_anchor_slot(
				status,
				info.offset,
				info.type_name,
				info.type_args,
				info.is_nullable,
			);
			emit_asm(status, `ldr x0, [x29, #${info.offset}]\n`);
			emit_free(status);
			if (need_guard) {
				emit_asm(status, `${keep_prefix}_${name}:\n`);
			}
		}
		if (need_guard || need_save) {
			if (returns_fat_pair) {
				emit_return_pair_restore(status, return_save!);
			} else {
				emit_asm(status, `ldr x0, [x29, #${return_save!}]\n`);
			}
		}
	}

	const total_stack = Math.ceil((status.stack_size || 0) / 16) * 16;
	status.code = status.code.replace(
		`sub sp, sp, #${stack_placeholder}`,
		frame_reservation(status, total_stack),
	);
	// Now that the local frame size is known, resolve the per-overflow-arg
	// placeholders emitted in the second prologue pass to their concrete x29
	// offsets. Each `str xN, [sp, #-16]!` between `stp x29, x30, [sp, #-16]!`
	// and `sub sp, sp, #STACK_SIZE` pushes sp 16 bytes further below the
	// caller's outgoing stack args, so the offset from x29 to slot 8+k grows
	// by 16 per push: 16 + 16*(callee_idx + loop_regs_used.length) +
	// total_stack + k*8. (loop_regs_used saves are inserted just above
	// `sub sp, sp, #STACK_SIZE` after the body is built, but they sit in the
	// emitted instruction stream between the first-pass saves and the sub, so
	// they count here.)
	if (total_stack > 0) {
		emit_asm(status, `add sp, sp, #${total_stack}\n`);
	}
	status.code = patch_overflow_placeholders(
		status.code,
		label_name,
		callee_idx + loop_regs_used.length,
		total_stack,
	);

	for (let i = loop_regs_used.length - 1; i >= 0; i--) {
		emit_asm(status, `ldr ${loop_regs_used[i]}, [sp], #16\n`);
	}

	for (let ci = callee_idx - 1; ci >= 0; ci--) {
		emit_asm(status, `ldr ${callee_saved[ci]}, [sp], #16\n`);
	}

	if (init_struct_size > 0) {
		emit_asm(status, `add sp, sp, #${init_struct_size}\n`);
	}

	emit_asm(status, `ldp x29, x30, [sp], #16\n`);
	emit_asm(status, `ret\n`);

	status.code = peephole_optimize(status.code);
	rename_local_data_labels(status, label_name);
	status.local_data_labels = old_local_data_labels;

	if (is_nested) {
		if (status.function_data) {
			emit_asm(status, status.function_data);
		}
		status.function_data = old_function_data;
		if (!status.nested_functions) status.nested_functions = "";
		status.nested_functions += status.code;
		status.code = old_code;
	} else {
		// Rejoin the outer text with one append. The literal-pool data and
		// nested/closure definitions flush AFTER this in the dead zone, so
		// the emitted order matches the historical whole-file accumulation.
		status.code = old_code + status.code;
		if (status.function_data) {
			emit_asm(status, status.function_data);
			status.function_data = undefined;
		}
		if (status.nested_functions) {
			emit_asm(status, status.nested_functions);
			status.nested_functions = undefined;
		}
		// Closure thunks + descriptors (CLOSURE.md) flush in the same
		// dead zone: after the function's `ret`, before the next label.
		if (status.closure_definitions) {
			emit_asm(status, status.closure_definitions);
			status.closure_definitions = undefined;
		}
	}

	status.scoped_declarations = old_scoped_declarations;
	status.outer_scope_declarations = old_outer_scope_declarations;
	status.moved = old_moved;
	status.mv_owns_flag = old_mv_owns_flag;
	status.heap_string_tuple_fields = old_heap_string_tuple_fields;
	status.tuple_pending_field_strdups = old_tuple_pending_field_strdups;
	status.heap_struct_arrays = old_heap_struct_arrays;
	status.heap_nested_array_types = old_heap_nested_array_types;
	status.stack_buffer_arrays = old_stack_buffer_arrays;
	status.heap_string_fields = old_heap_string_fields;
	status.heap_strings = old_heap_strings;
	status.partial_param_moves = old_partial_param_moves;
	status.string_owns_flags = old_string_owns_flags;
	status.heap_string_arrays = old_heap_string_arrays;
	status.heap_owned_string_arrays = old_heap_owned_string_arrays;
	status.heap_class_arrays = old_heap_class_arrays;
	status.heap_array_vars = old_heap_array_vars;
	status.owned_array_params = old_owned_array_params;
	status.heap_cleanup_stack = old_heap_cleanup_stack;
	status.trait_class_frames = old_trait_class_frames;
	status.current_function_name = old_function_name;
	status.current_function = old_current_function;
	status.current_function_is_closure = old_is_closure;
	status.stack_size = old_stack_size;
	status.stack_offsets = old_stack_offsets;
	status.string_literal_labels = old_string_literal_labels;
	status.closure_env_slot = old_closure_env_slot;
	status.closure_env_offsets = old_closure_env_offsets;
	status.function_param_regs = old_function_param_regs;
	status.function_param_vars = old_function_param_vars;
	status.function_array_params = old_function_array_params;
	status.function_ref_params = old_function_ref_params;
	status.ref_slot_vars = old_ref_slot_vars;
	status.ref_class_slots = old_ref_class_slots;
	status.ref_trait_slots = old_ref_trait_slots;
	status.ref_trait_param_traits = old_ref_trait_param_traits;
	status.function_struct_param_slots = old_struct_param_slots;
	status.function_param_types = old_function_param_types;
	status.function_local_types = old_function_local_types;
	status.variable_types = old_variable_types;
	status.function_variadic_params = old_variadic_params_aarch64;
	status.function_view_params = old_view_params;
	status.function_return_label = old_return_label;
	status.entry_main_body = old_entry_main_body;
	status.struct_return_buffer = old_struct_return_buffer;
	status.return_buffer_stack_offset = old_return_buffer_stack_offset;
	status.function_return_type = old_function_return_type;
}

/**
 * Entry-dup the ref-param string fields the body stores through
 * CONDITIONALLY (see ref_param_entry_dup_fields): load the field pair's
 * ptr half, strdup it, store the fresh pointer back — with the field
 * recorded in heap_string_fields — so the field is heap-owned on every
 * path out of the function and the call-site record transfer is sound.
 * Mirrors the C backend's emit_ref_param_entry_dups; the len half is
 * unchanged by a dup, so only the ptr half is rewritten. A nullable
 * string field guards the dup (strdup(NULL) traps; a null pair stores as
 * null and every reclaim path no-ops on free(NULL)).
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
		for (const field of fields) {
			const offset = get_field_offset(param.type.name!, field, status);
			// The base address of the ref param's storage — the same
			// resolution the field-store path uses for a value target.
			const paramReg = status.function_param_regs?.get(param.name);
			if (paramReg) {
				emit_asm(status, `mov x0, ${paramReg}\n`);
			} else if (is_local_ref_var(param.name, status)) {
				emit_deref_var_address(status, "x0", param.name);
			} else {
				emit_var_address(status, "x0", param.name);
			}
			emit_asm(status, `str x0, [sp, #-16]!\n`);
			emit_asm(status, `ldr x1, [x0, #${offset + 8}]\n`);
			emit_asm(status, `ldr x0, [x0, #${offset}]\n`);
			const nullable = !!struct?.fields.find((f) => f.name === field)?.type.is_nullable;
			let skip_label: string | undefined;
			if (nullable) {
				skip_label = `.Lentry_dup_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
				emit_asm(status, `cbz x0, ${skip_label}\n`);
			}
			emit_strdup(status);
			if (skip_label) {
				emit_asm(status, `${skip_label}:\n`);
			}
			emit_asm(status, `ldr x1, [sp], #16\n`);
			emit_asm(status, `str x0, [x1, #${offset}]\n`);
			if (!status.heap_string_fields) status.heap_string_fields = new Set<string>();
			status.heap_string_fields.add(`${param.name}.${field}`);
		}
	}
}

/**
 * Give the function's local static arrays (status.local_data_labels) a label
 * of their own — `<function>__<name>` — in its text and its pooled data.
 */
export function rename_local_data_labels(status: BuildStatus, label_name: string): void {
	if (!status.local_data_labels?.size) return;
	for (const name of status.local_data_labels) {
		// Only where an instruction or directive names the label — its
		// definition, `@PAGE`/`@PAGEOFF`, `adr`, `ldr =` — never a mnemonic,
		// register or string literal that happens to be spelled the same
		// (a local array named `b`).
		const pattern = new RegExp(
			`^([ \\t]*)${name}(?=:)` +
				`|(?<![\\w.$])${name}(?=@PAGE)` +
				`|(?<=\\badr[ \\t]+\\w+,[ \\t]*)${name}(?![\\w$.])` +
				`|(?<=\\bldr[ \\t]+\\w+,[ \\t]*=)${name}(?![\\w$.])`,
			"gm",
		);
		const label = `${label_name}__${name}`;
		const rename = (text: string): string =>
			text.replace(pattern, (_, indent: string | undefined) => `${indent ?? ""}${label}`);
		status.code = rename(status.code);
		if (status.function_data) status.function_data = rename(status.function_data);
	}
}

/** Where a `mv ...T` pack sits for the return path's per-element reclaim. */
export interface MovedVariadicSlot {
	offset: number;
	len_offset: number;
	variadic_elem?: StructNode;
	variadic_trait?: string;
}

/**
 * Reclaim every element of an owned variadic pack at a function's return:
 * a value struct's destroys in place, or a trait box's destroy and free.
 * Shared by free functions and methods.
 */
export function emit_moved_variadic_teardown(status: BuildStatus, info: MovedVariadicSlot): void {
	const elem = info.variadic_elem;
	const size = elem ? get_struct_size(elem.name, status) : 8;
	const idx_slot = allocate_stack_space(status, 8);
	const cur_slot = allocate_stack_space(status, 8);
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	emit_asm(status, `str xzr, [x29, #${idx_slot}]\n`);
	emit_asm(status, `.Lvdestroy_top_${id}:\n`);
	emit_asm(status, `ldr x9, [x29, #${idx_slot}]\n`);
	emit_asm(status, `ldr x10, [x29, #${info.len_offset}]\n`);
	emit_asm(status, `cmp x9, x10\n`);
	emit_asm(status, `b.ge .Lvdestroy_end_${id}\n`);
	emit_asm(status, `ldr x10, [x29, #${info.offset}]\n`);
	emit_asm(status, `mov x11, #${size}\n`);
	emit_asm(status, `madd x10, x9, x11, x10\n`);
	emit_asm(status, `str x10, [x29, #${cur_slot}]\n`);
	if (elem) {
		emit_destroy_for_array_elem(
			status,
			elem,
			() => emit_asm(status, `ldr x0, [x29, #${cur_slot}]\n`),
			0,
		);
	} else {
		// The slot holds the element's box pointer: destroy through
		// the trait, then free it (the single `mv Trait` reclaim).
		emit_asm(status, `ldr x10, [x29, #${cur_slot}]\n`);
		emit_asm(status, `ldr x10, [x10]\n`);
		emit_asm(status, `str x10, [x29, #${cur_slot}]\n`);
		emit_destroy_for_anchor_slot(status, cur_slot, info.variadic_trait!);
		emit_asm(status, `ldr x0, [x29, #${cur_slot}]\n`);
		emit_free(status);
	}
	emit_asm(status, `ldr x9, [x29, #${idx_slot}]\n`);
	emit_asm(status, `add x9, x9, #1\n`);
	emit_asm(status, `str x9, [x29, #${idx_slot}]\n`);
	emit_asm(status, `b .Lvdestroy_top_${id}\n`);
	emit_asm(status, `.Lvdestroy_end_${id}:\n`);
}
