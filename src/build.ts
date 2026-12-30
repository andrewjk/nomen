import { fold_address_arithmetic_lines } from "./build_aarch64/asm_addr_fold.ts";
import { arith_fuse_lines } from "./build_aarch64/asm_arith_fuse.ts";
import { branch_cinc_lines } from "./build_aarch64/asm_branch_cinc.ts";
import { invert_branch_over_branch_lines } from "./build_aarch64/asm_branch_invert.ts";
import { call_clobbers_lines } from "./build_aarch64/asm_call_clobbers.ts";
import { call_frame_lines } from "./build_aarch64/asm_call_frame.ts";
import { keep_call_slots_in_registers_lines } from "./build_aarch64/asm_call_slot_regs.ts";
import { coalesce_copies_lines } from "./build_aarch64/asm_coalesce.ts";
import { cold_blocks_lines } from "./build_aarch64/asm_cold_blocks.ts";
import { ColdPanics } from "./build_aarch64/asm_cold_panics.ts";
import { fold_constant_indexes_lines } from "./build_aarch64/asm_const_index.ts";
import { copy_fold_lines } from "./build_aarch64/asm_copy_fold.ts";
import { fold_cset_cinc_lines } from "./build_aarch64/asm_cset_cinc.ts";
import { eliminate_dead_cycle_moves_lines } from "./build_aarch64/asm_cycle_dead_moves.ts";
import { drop_dead_frames_lines } from "./build_aarch64/asm_dead_frame.ts";
import {
	drop_dead_if_labels_lines,
	drop_dead_labels_lines,
} from "./build_aarch64/asm_dead_labels.ts";
import { element_forward_lines } from "./build_aarch64/asm_element_forward.ts";
import { element_promote_lines } from "./build_aarch64/asm_element_promote.ts";
import { elf_spellings_lines, is_elf_platform } from "./build_aarch64/asm_elf.ts";
import { duplicate_epilogues_lines } from "./build_aarch64/asm_epilogue_dup.ts";
import { expand_far_adr_addresses_lines } from "./build_aarch64/asm_expand_adr.ts";
import { expand_large_mov_immediates_lines } from "./build_aarch64/asm_expand_mov.ts";
import { field_licm_lines } from "./build_aarch64/asm_field_licm.ts";
import { float_slot_store_lines } from "./build_aarch64/asm_float_slot_store.ts";
import { float_staging_lines } from "./build_aarch64/asm_float_staging.ts";
import { fold_64bit_arithmetic_lines } from "./build_aarch64/asm_fold64.ts";
import {
	foreign_direct_calls_lines,
	reset_passthrough_foreign,
} from "./build_aarch64/asm_foreign_direct.ts";
import { eliminate_dead_fp_values_lines } from "./build_aarch64/asm_fp_dce.ts";
import { fp_pairs_lines } from "./build_aarch64/asm_fp_pairs.ts";
import { fp_values_early_lines, fp_values_lines } from "./build_aarch64/asm_fp_values.ts";
import { global_copy_prop_lines } from "./build_aarch64/asm_global_copy_prop.ts";
import { convert_loop_invariant_branches_lines } from "./build_aarch64/asm_if_convert.ts";
import { inline_copies_lines } from "./build_aarch64/asm_inline_copies.ts";
import { remove_inline_rebinds_lines } from "./build_aarch64/asm_inline_rebind.ts";
import { thread_jumps_lines } from "./build_aarch64/asm_jump_thread.ts";
import { rewrite_large_frame_offsets_lines } from "./build_aarch64/asm_large_frame.ts";
import { late_dce_lines } from "./build_aarch64/asm_late_dce.ts";
import { inline_tiny_leaf_calls_lines } from "./build_aarch64/asm_leaf_call_inline.ts";
import {
	drop_leaf_frames_lines,
	drop_self_moves_lines,
	keep_leaf_slots_in_registers_lines,
} from "./build_aarch64/asm_leaf_param_regs.ts";
import { linear_sums_lines } from "./build_aarch64/asm_linear_sums.ts";
import { list_push_lines } from "./build_aarch64/asm_list_push.ts";
import {
	register_foreign_arg_reads,
	reset_foreign_arg_reads,
} from "./build_aarch64/asm_liveness.ts";
import {
	convert_float_selects_lines,
	eliminate_duplicate_fpr_loads_lines,
} from "./build_aarch64/asm_load_cse.ts";
import { localize_labels_lines } from "./build_aarch64/asm_local_labels.ts";
import { fold_logical_immediates_lines } from "./build_aarch64/asm_logical_imm.ts";
import { logical_value_lines } from "./build_aarch64/asm_logical_value.ts";
import { loop_address_lines } from "./build_aarch64/asm_loop_address.ts";
import { loop_bounds_lines } from "./build_aarch64/asm_loop_bounds.ts";
import { loop_carry_lines } from "./build_aarch64/asm_loop_carry.ts";
import { loop_checks_lines } from "./build_aarch64/asm_loop_checks.ts";
import {
	promote_loop_slots_late_lines,
	promote_loop_slots_lines,
} from "./build_aarch64/asm_loop_promote.ts";
import { rotate_loops_lines } from "./build_aarch64/asm_loop_rotate.ts";
import { loop_step_copy_lines } from "./build_aarch64/asm_loop_step_copy.ts";
import {
	is_macho_platform,
	rename_macho_local_functions_lines,
} from "./build_aarch64/asm_macho_labels.ts";
import { narrow_dead_upper_lines } from "./build_aarch64/asm_narrow.ts";
import {
	eliminate_dead_copy_moves_lines,
	eliminate_redundant_widen_masks_lines,
	optimize_frame_slots_lines,
	run_float_forwarding_lines,
} from "./build_aarch64/asm_opt.ts";
import { page_loops_lines } from "./build_aarch64/asm_page_loops.ts";
import { pair_load_rename_lines } from "./build_aarch64/asm_pair_load_rename.ts";
import { pair_saves_lines } from "./build_aarch64/asm_pair_saves.ts";
import { pair_stores_lines } from "./build_aarch64/asm_pair_stores.ts";
import { panic_exit_lines } from "./build_aarch64/asm_panic_exit.ts";
import { reduce_pointer_walks_lines } from "./build_aarch64/asm_pointer_walk.ts";
import { previous_element_lines } from "./build_aarch64/asm_previous_element.ts";
import { prune_unreachable_functions_lines } from "./build_aarch64/asm_prune_functions.ts";
import { push_loops_lines } from "./build_aarch64/asm_push_loops.ts";
import { push_pop_forward_lines } from "./build_aarch64/asm_push_pop.ts";
import { push_scratch_lines } from "./build_aarch64/asm_push_scratch.ts";
import rename_register_labels from "./build_aarch64/asm_register_labels.ts";
import { rematerialize_constants_lines } from "./build_aarch64/asm_remat.ts";
import { save_free_regs_lines } from "./build_aarch64/asm_save_free_regs.ts";
import { shared_constants_lines } from "./build_aarch64/asm_shared_constants.ts";
import { shrink_wrap_lines } from "./build_aarch64/asm_shrink_wrap.ts";
import { last_sign_fixups_lines, sign_fixups_lines } from "./build_aarch64/asm_sign_fixups.ts";
import { slot_copies_lines } from "./build_aarch64/asm_slot_copies.ts";
import { rewrite_slot_pushes_lines } from "./build_aarch64/asm_slot_push.ts";
import { keep_slots_in_scratch_lines } from "./build_aarch64/asm_slot_scratch.ts";
import { forward_fp_reloads_lines } from "./build_aarch64/asm_spill_forward.ts";
import { rehome_splice_registers_lines } from "./build_aarch64/asm_splice_regs.ts";
import { rehome_splice_slots_lines } from "./build_aarch64/asm_splice_slots.ts";
import { elide_stack_staging_lines } from "./build_aarch64/asm_staging_elide.ts";
import { store_carry_lines } from "./build_aarch64/asm_store_carry.ts";
import { forward_stores_to_loads_lines } from "./build_aarch64/asm_store_forward.ts";
import {
	set_tail_targets,
	tail_calls_lines,
	tail_frees_lines,
} from "./build_aarch64/asm_tail_calls.ts";
import { trace_functions_lines } from "./build_aarch64/asm_trace.ts";
import { unread_stores_lines } from "./build_aarch64/asm_unread_stores.ts";
import { unroll_loops_x2_lines } from "./build_aarch64/asm_unroll2.ts";
import { elide_unused_saves_lines } from "./build_aarch64/asm_unused_saves.ts";
import { value_reuse_lines } from "./build_aarch64/asm_value_reuse.ts";
import {
	duplicate_loop_headers_lines,
	merge_value_tests_lines,
} from "./build_aarch64/asm_value_tests.ts";
import { propagate_vector_copies_lines } from "./build_aarch64/asm_vector_copies.ts";
import { vector_forward_lines } from "./build_aarch64/asm_vector_forward.ts";
import { vector_slot_promote_lines } from "./build_aarch64/asm_vector_slot_promote.ts";
import { vectorize_lines } from "./build_aarch64/asm_vectorize.ts";
import { vectorize_bytes_lines } from "./build_aarch64/asm_vectorize_bytes.ts";
import { drop_weak_guards_lines, registers_weak_handles } from "./build_aarch64/asm_weak_guard.ts";
import { zero_branch_lines } from "./build_aarch64/asm_zero_branch.ts";
import { reset_access_temp_counter } from "./build_aarch64/build_access_node.ts";
import { reset_assign_join_counter } from "./build_aarch64/build_assignment_node.ts";
import { reset_decl_const_counters } from "./build_aarch64/build_declaration_node.ts";
import { reset_label_counter as reset_for_label_counter } from "./build_aarch64/build_for_loop_node.ts";
import { reset_temp_counter as reset_func_call_temp_counter } from "./build_aarch64/build_function_call_node.ts";
import { reset_label_counter as reset_func_label_counter } from "./build_aarch64/build_function_node.ts";
import { reset_label_counter as reset_if_label_counter } from "./build_aarch64/build_if_else_node.ts";
import { reset_inline_counter } from "./build_aarch64/build_inline_method.ts";
import { reset_label_counter as reset_match_label_counter } from "./build_aarch64/build_match_node.ts";
import build_aarch64_node from "./build_aarch64/build_node.ts";
import { reset_string_counter as reset_op_string_counter } from "./build_aarch64/build_operation_node.ts";
import { reset_static_literal_counter } from "./build_aarch64/build_return_node.ts";
import { ensure_concurrency_runtime_a64 } from "./build_aarch64/build_spawn_node.ts";
import { ensure_weak_runtime_a64 } from "./build_aarch64/build_spawn_node.ts";
import { reset_label_counter as reset_switch_label_counter } from "./build_aarch64/build_switch_node.ts";
import { reset_string_counter as reset_value_string_counter } from "./build_aarch64/build_value_node.ts";
import { reset_label_counter as reset_while_label_counter } from "./build_aarch64/build_while_loop_node.ts";
import { add_aarch64_debug_info } from "./build_aarch64/debug_dwarf.ts";
import { lift_functions_lines, stack_balance_errors_from_lift } from "./build_aarch64/lift_asm.ts";
import { reset_neon_counter } from "./build_aarch64/neon_emit.ts";
import { end_scratch, free_scratch, start_scratch } from "./build_aarch64/scratch.ts";
import type_buffer_accesses from "./build_aarch64/typed_buffer_access.ts";
import { emit_string_malloc, HEAP_FREE_SYMBOL } from "./build_aarch64/utils/audit.ts";
import {
	companion_function_label,
	companion_references,
	generate_companion,
} from "./build_aarch64/utils/c_companion.ts";
import { install_asm_code_buffer } from "./build_aarch64/utils/code_buffer.ts";
import { scan_heap_returning_functions } from "./build_aarch64/utils/scan_heap_returns.ts";
import {
	scan_inline_candidates,
	set_auto_inline_library_only,
	set_split_library_globals,
	set_inline_method_registry,
} from "./build_aarch64/utils/scan_inline_candidates.ts";
import { reset_string_field_counter } from "./build_c/build_assignment_node.ts";
import { reset_ns_default_counter } from "./build_c/build_function_call_node.ts";
import { reset_match_temp_counter } from "./build_c/build_match_node.ts";
import build_c_node from "./build_c/build_node.ts";
import { reset_ns_tmp_counter } from "./build_c/build_operation_node.ts";
import type BuildStatus from "./build_c/BuildStatus.ts";
import { prune_unreachable_c_functions } from "./build_c/prune_c_functions.ts";
import c_function_name, {
	set_escaped_globals,
	set_program_names,
} from "./build_c/utils/c_function_name.ts";
import { escape_member_uses } from "./build_c/utils/c_member_name.ts";
import { set_c_typedef_mangling } from "./build_c/utils/c_type.ts";
import { flat_lines, join_lines, split_lines } from "./build_common/asm_lines.ts";
import { create_debug_state, finalize_c_lines } from "./build_common/debug_info.ts";
import emission_label from "./build_common/emission_label.ts";
import { add_a64_call_places, add_c_call_places } from "./build_common/library_call_places.ts";
import { localize_moved_params } from "./build_common/localize_moved_params.ts";
import { optimize_asm_lines } from "./build_common/optimize_asm.ts";
import { rename_hidden_functions } from "./build_common/rename_hidden_functions.ts";
import { reorder_minmax_updates } from "./build_common/reorder_minmax_updates.ts";
import { reroot_carried_adds } from "./build_common/reroot_carried_adds.ts";
import { split_computed_globals } from "./build_common/split_computed_globals.ts";
import { A64_LIT_END, A64_LIT_SECTION, A64_LIT_START } from "./build_common/static_lit.ts";
import { escape_asciz } from "./build_common/string_escapes.ts";
import { gather_normalized_struct_returners } from "./build_common/struct_return_classification.ts";
import { C_TRACE_DECLARATIONS, trace_fiber_switches } from "./build_common/trace.ts";
import { wrap_ref_nullables } from "./build_common/wrap_ref_nullables.ts";
import build_js from "./build_js/build_js.ts";
import { parse_interp_name } from "./check/utils/interp_arg_kinds.ts";
import { stamp_known_null_field_writes } from "./check/utils/known_null_fields.ts";
import { stamp_last_use_moves } from "./check/utils/last_use.ts";
import default_platform from "./default_platform.ts";
import { darwin_version } from "./host_info.ts";
import BaseNode from "./nodes/BaseNode.ts";
import { child_nodes } from "./nodes/child_nodes.ts";
import type FunctionNode from "./nodes/FunctionNode.ts";
import type MatchNode from "./nodes/MatchNode.ts";
import RawNode from "./nodes/RawNode.ts";
import type RootNode from "./nodes/RootNode.ts";
import type BuildResult from "./types/BuildResult.ts";

/** Labels of the program's own (non-library) top-level functions, and the
 *  label prefixes of its structs' methods (`Point_` for `Point.len`). */
function user_symbols(root: BaseNode): { names: Set<string>; prefixes: string[] } {
	const names = new Set<string>();
	const prefixes: string[] = [];
	for (const st of (root as RootNode).statements ?? []) {
		const node = st as BaseNode & { name?: string; is_library?: boolean; value?: BaseNode };
		if (node.is_library) continue;
		// (The C backend spells some labels its own way, `_nomen_id`.)
		const add = (label: string) => names.add(label).add(c_function_name(label));
		if (node.node_type === "func" && node.name) add(emission_label(node as FunctionNode));
		if (node.node_type === "declare" && node.name && node.value?.node_type === "func") {
			names.add(node.name);
			add(emission_label(node.value as FunctionNode));
		}
		if ((node.node_type === "struct" || node.node_type === "enum") && node.name) {
			prefixes.push(`${node.name}_`);
		}
	}
	return { names, prefixes };
}

/** The names of the program's own file-level variables. */
function user_globals(root: BaseNode): string[] {
	return ((root as RootNode).statements ?? []).flatMap((node) => {
		const decl = node as BaseNode & { name?: string; is_library?: boolean };
		return decl.node_type === "declare" && !decl.is_library && decl.name ? [decl.name] : [];
	});
}

/** Every name the program itself declares or mentions, if one of them starts
 *  with `_nomen_`. (None does in almost every program: `[]` then.) */
function program_names(root: BaseNode): Set<string> {
	const names = new Set<string>();
	const visit = (node: BaseNode): void => {
		const named = node as BaseNode & { name?: unknown; value?: unknown; cases?: unknown };
		if (typeof named.name === "string") names.add(named.name);
		if (node.node_type === "value") names.add(named.value as string);
		if (node.node_type === "match") {
			for (const arm of (node as MatchNode).cases) for (const p of arm.params ?? []) names.add(p);
		}
		for (const child of child_nodes(node)) visit(child);
	};
	for (const node of (root as RootNode).statements ?? []) {
		if (!(node as { is_library?: boolean }).is_library) visit(node);
	}
	return [...names].some((name) => name.startsWith("_nomen_")) ? names : new Set();
}

/** The member names of every struct, trait and enum payload in the build. */
function member_names(status: BuildStatus): Set<string> {
	const names = new Set<string>();
	for (const type of [...status.structs, ...status.traits]) {
		for (const field of type.fields) names.add(field.name);
	}
	for (const type of status.enums) {
		for (const c of type.cases) for (const param of c.params) names.add(param.name);
	}
	return names;
}

/** The names of the library's file-level `var`s. */
function library_global_vars(root: RootNode): Set<string> {
	const names = new Set<string>();
	for (const node of root.statements) {
		const decl = node as BaseNode & { name?: string; is_library?: boolean; declaration?: string };
		if (decl.node_type === "declare" && decl.is_library && decl.declaration === "var") {
			names.add(decl.name!);
		}
	}
	return names;
}

type BuildOptions = {
	arch?: "c" | "aarch64" | "js";
	/** JS backend: `node` (default) or `browser` (no imports, host-captured
	 *  Console output — used by the site's REPL). */
	js_target?: "node" | "browser";
	platform?: string;
	audit?: boolean;
	/** Time every function the program wrote and count its allocations
	 *  (src/trace_runtime.c). Native backends, whole programs only. Implies
	 *  `audit`, whose allocator wrappers report the allocations. */
	trace?: boolean;
	emit_mode?: "all" | "system" | "user";
	system_struct_names?: Set<string>;
	/** Release mode: run the optimization passes over the generated code.
	 *  For the aarch64 backend this is the asm-level equivalent of the
	 *  clang -O2 the C backend receives at link time (clang's optimizer
	 *  never sees the assembly — it goes straight to the assembler). */
	optimize?: boolean;
	/** Opt in to FP reassociation (the analog of clang's `-ffast-math`
	 *  reduction behavior): float loop reductions (`acc = acc + …`)
	 *  vectorize under NEON, which changes summation order — results may
	 *  differ in the last ulp vs the scalar loop. Everything else
	 *  (elementwise vectorization) is bit-exact and unaffected. */
	fast_math?: boolean;
	/** aarch64: rename internal control-flow labels to the platform's
	 *  assembler-local prefix (asm_local_labels.ts), keeping them out of
	 *  the symbol table so profilers attribute samples to functions. */
	local_labels?: boolean;
	/** User-TU builds only (set by build_split): whether the system TU
	 *  emitted the WeakHandle registry definition. */
	system_defines_weak_runtime?: boolean;
	/** Source-level debug info (docs/DEBUGGING.md): `#line` directives
	 *  (C), `.file`/`.loc` + CFI + DWARF records (aarch64), a source map
	 *  (JS). `generated_file` names the emitted file, so generated
	 *  runtime code maps back to it rather than to a `.nm` line. */
	debug?: boolean | { generated_file?: string };
};

/**
 * aarch64 assembly passes the build must run whatever NOMEN_ASM_SKIP says:
 * without them the assembly doesn't assemble or link (unencodable operands,
 * far addresses, Mach-O label rules) — they make code legal, not faster.
 */
const REQUIRED_ASM_PASSES = new Set([
	"foreign_direct_calls_lines",
	"prune_unreachable",
	"rename_macho_local_functions_lines",
	"rewrite_large_frame_offsets_lines",
	"expand_large_mov_immediates_lines",
	"expand_far_adr_addresses_lines",
]);

/**
 * NOMEN_ASM_SKIP turns aarch64 assembly passes off by function name, for
 * finding which pass miscompiles a program: a comma-separated list of names,
 * or `all` for every pass that isn't required (REQUIRED_ASM_PASSES).
 * test/differential compares a program's output with and without them.
 */
function skips_pass(name: string, debug_unoptimized = false): boolean {
	if (REQUIRED_ASM_PASSES.has(name)) return false;
	// A debug build that isn't also --release keeps the emitted code as is
	// (the -O0 of the aarch64 backend): the debug info's variable locations
	// are recorded at emission, and the slot/register passes would move the
	// variables out from under them (docs/DEBUGGING.md).
	if (debug_unoptimized) return true;
	const spec = process.env.NOMEN_ASM_SKIP;
	if (!spec) return false;
	return spec === "all" || spec.split(",").some((s) => s.trim() === name);
}

/** The names NOMEN_ASM_SKIP accepts: every pass in the build's pipeline. */
export function asm_pass_names(): string[] {
	return [...ASM_PASS_NAMES];
}
const ASM_PASS_NAMES = new Set<string>(["call_clobbers_lines"]);

export default function build(root: BaseNode, options: BuildOptions = {}): BuildResult {
	// Release-mode AST pre-pass shared by both native backends: re-root
	// loop-carried integer add chains (reroot_carried_adds.ts). The AST is
	// shared between builds, so the rewrite is undone afterwards.
	const undo = options.optimize && options.arch !== "js" ? reroot_carried_adds(root) : undefined;
	// Both native backends: move a min/max chain's loop-carried update last
	// (reorder_minmax_updates.ts).
	const undo_minmax =
		options.optimize && options.arch !== "js" ? reorder_minmax_updates(root) : undefined;
	const undo_globals =
		options.arch !== "js" ? split_computed_globals(root, options.arch) : undefined;
	const undo_refs = options.arch !== "js" ? wrap_ref_nullables(root) : undefined;
	const undo_params = options.arch !== "js" ? localize_moved_params(root) : undefined;
	try {
		return build_impl(root, options);
	} finally {
		undo_params?.();
		undo_refs?.();
		undo_globals?.();
		undo_minmax?.();
		undo?.();
	}
}

function build_impl(root: BaseNode, options: BuildOptions): BuildResult {
	if (options.trace) options = { ...options, audit: true };
	reset_foreign_arg_reads();
	// The runtime's own allocator takes a size (a64_empty_string_runtime).
	register_foreign_arg_reads("_nomen_string_malloc", ["x0"]);
	reset_passthrough_foreign();
	const checked_arch = (root as RootNode).checked_arch;
	if (checked_arch && checked_arch !== (options.arch ?? "c")) {
		throw new Error(
			`build(): this tree was checked for "${checked_arch}" but is being built for ` +
				`"${options.arch ?? "c"}" — parse once per target`,
		);
	}
	if (options.arch !== "aarch64") rename_hidden_functions(root);
	if (options.arch === "js") {
		return build_js(root, {
			target: options.js_target,
			debug: options.debug
				? { file: typeof options.debug === "object" ? options.debug.generated_file : undefined }
				: undefined,
		});
	}
	if (options.emit_mode === "user" && options.system_struct_names) {
		for (const node of (root as RootNode).statements) {
			const func = node as FunctionNode;
			if (node.node_type === "func" && func.prebuilt_label) func.label_name = func.prebuilt_label;
		}
	}
	let status: BuildStatus = {
		root,
		structs: [],
		traits: [],
		enums: [],
		bitsets: [],
		headers: "",
		code: "",
		emit_mode: options.emit_mode ?? "all",
		system_defines_weak_runtime: options.system_defines_weak_runtime,
		system_struct_names: options.system_struct_names,
		scoped_declarations: [],
		interpolate_string_counts: new Set(),
		interpolate_mixed: new Set(),
		strings: new Map(),
		float_literals: new Map(),
		string_literal_names: new Set(),
		class_decl_frame: new Map(),
		class_alias_vars: new Set(),
		alias_owns_flag: new Map(),
		ref_class_slots: new Map(),
		audit: options.audit,
		trace: options.trace,
		fast_math: options.fast_math,
		optimize: options.optimize,
		platform: options.platform ?? default_platform(),
		emitted_struct_bodies: new Set(),
		emitted_struct_header_bodies: new Set(),
		vtable_data: "",
	};
	if (options.debug && (root as RootNode).source !== undefined) {
		status.debug = create_debug_state(
			(root as RootNode).source!,
			(root as RootNode).file_paths?.[0] || undefined,
		);
	}
	const debug_generated_file =
		(typeof options.debug === "object" && options.debug.generated_file) ||
		(options.arch === "aarch64" ? "main.s" : "main.c");

	// Reset per build so the C-backend-only typedef-mangling flag never leaks
	// across build() calls (e.g. a prior GUI C build leaving it on for a later
	// aarch64 build, which would corrupt the companion's primitive c_type
	// lookups). The C branch below re-enables it when this build pulls in ObjC.
	set_c_typedef_mangling(false);
	// (The assembly's are data labels: asm_register_labels.ts.)
	set_escaped_globals(options.arch === "aarch64" ? [] : user_globals(root));
	set_program_names(program_names(root));

	// Reset the C backend's module-level temp counters so two builds in the
	// same process are byte-identical (the NIR emission tests require this;
	// the aarch64 counters below get the same treatment).
	reset_string_field_counter();
	reset_ns_default_counter();
	reset_match_temp_counter();
	reset_ns_tmp_counter();

	// Move-on-last-use stamping (STRING_PLAN tranche 4): mark `var u = t`
	// declares whose heap-string source is proven dead after, so the backends
	// transfer the pair instead of strdup'ing. Semantic stamps on the shared
	// AST — idempotent, and cleared by the kill-switch (the consumers also
	// check the live switch, so a toggled rebuild stays deterministic).
	stamp_last_use_moves(root);
	// Known-null field writes: `x.f = …` right after `var x = T()` displaces
	// a default `null`, so the aarch64 field store skips its dead reclaim.
	stamp_known_null_field_writes(root);

	// Return-boundary normalization classification (whole-program AST
	// pre-pass): which functions return value structs whose string fields
	// are uniformly heap-owned. Must run BEFORE any function body builds —
	// callers consult it during declaration builds, and a build-order
	// registry would be invisible to enclosing-function callers (nested
	// functions build after the enclosing body).
	gather_normalized_struct_returners(root, status);

	// The aarch64 program as lines, from the optimization passes through the
	// validator, the companion renames and label localization, joined into
	// status.code once at the end (status.code is stale in between; nothing
	// in that stretch reads it).
	let a64_lines: string[] | undefined;
	if (options.arch === "aarch64") {
		// Chunked code buffer (build_aarch64/utils/code_buffer.ts): the
		// emitter's per-instruction newline guards and length markers must
		// not flatten the accumulated code — installs the `code` accessor
		// the emit/ensure/len helpers drive.
		install_asm_code_buffer(status);
		reset_value_string_counter();
		reset_op_string_counter();
		reset_static_literal_counter();
		reset_if_label_counter();
		reset_for_label_counter();
		reset_while_label_counter();
		reset_func_label_counter();
		reset_match_label_counter();
		reset_switch_label_counter();
		reset_access_temp_counter();
		reset_func_call_temp_counter();
		reset_assign_join_counter();
		reset_inline_counter();
		reset_decl_const_counters();
		reset_neon_counter();
		status.heap_returning_functions = scan_heap_returning_functions(root);
		set_split_library_globals(
			options.emit_mode === "user" ? library_global_vars(root as RootNode) : undefined,
		);
		// Debug builds keep every call a real call, so breakpoints inside a
		// function hit and `bt` shows its frame (docs/DEBUGGING.md).
		status.inline_functions = status.debug ? new Map() : scan_inline_candidates(root);
		// A traced function keeps its calls: spliced into its caller it would
		// be missing from the report.
		set_auto_inline_library_only(!!options.trace);
		if (options.trace) {
			for (const [name, func] of status.inline_functions) {
				if (!(func as FunctionNode).is_library) status.inline_functions.delete(name);
			}
		}
		set_inline_method_registry(status.structs);
		const untype_buffer_accesses = type_buffer_accesses(root);
		build_aarch64_node(root, status);
		untype_buffer_accesses();
		// `<Box_T>_box_clone` helpers (the Box-in-container fix) buffer during
		// the walk (their call sites are mid-function-body: the specialized
		// load_T emitters) and flush at file scope — the .s has no nesting.
		if (status.box_clone_definitions) {
			status.code += status.box_clone_definitions;
			status.box_clone_definitions = undefined;
		}
		// For every trait, emit a `<Trait>_destroy` shim that dispatches
		// through the destroy slot at index 0 of the struct's vtable. This
		// makes the T_destroy reference inside HandleBuffer<Trait>'s raw
		// #destroy block (substituted to `<Trait>_destroy`) resolve to a real
		// symbol that reaches the actual conforming struct's destroy. Without
		// it, a trait-typed heterogeneous collection (e.g. HandleBuffer<Speaker>
		// of `Dog`/`Cat`) would fail to link. Dedupe by name —
		// status.traits can carry duplicates today (gather_structs pushes per-
		// block, and conformance by multiple structs to the same trait can
		// re-add it via different paths).
		const emitted_trait_destroys = new Set<string>();
		for (const trait of status.traits) {
			if (emitted_trait_destroys.has(trait.name)) continue;
			// Partition destroy shims by trait origin so they land in the same
			// TU as the HandleBuffer<Trait> that references them (a system trait
			// collection is always System-origin → system TU; a user trait
			// collection → user TU). Avoids duplicate symbols across TUs.
			if (status.emit_mode === "system" && !trait.is_library) continue;
			if (status.emit_mode === "user" && trait.is_library) continue;
			emitted_trait_destroys.add(trait.name);
			const label = `${trait.name}_destroy`;
			const end_label = `.L${label}_end`;
			status.code += `\n.p2align 2\n`;
			// A system TU exports its shims (user TUs holding a library trait
			// collection — HandleBuffer<Control> — call them).
			if (status.emit_mode === "system" && status.platform !== "windows") {
				status.code += `.globl _${label}\n_${label} = ${label}\n`;
			}
			status.code += `${label}:\n`;
			status.code += `stp x29, x30, [sp, #-16]!\n`;
			status.code += `ldr x9, [x0]\n`; // x9 = *obj = vtable
			status.code += `ldr x9, [x9]\n`; // x9 = vtable[0] = destroy_funcs ptr
			status.code += `cbz x9, ${end_label}\n`;
			status.code += `ldr x9, [x9]\n`; // x9 = destroy_funcs[0] = destroy fn ptr
			status.code += `cbz x9, ${end_label}\n`;
			status.code += `blr x9\n`; // call destroy(obj); x0 still holds obj
			status.code += `${end_label}:\n`;
			status.code += `ldp x29, x30, [sp], #16\n`;
			status.code += `ret\n`;
		}
		if (status.vtable_data) {
			// Vtable data holds absolute relocations (`.quad function_symbol`),
			// which macOS arm64 forbids in the read-only __TEXT segment. Emit
			// it in the __DATA segment and switch back to __TEXT afterwards so
			// the trailing string literals and interpolate helpers stay in code.
			status.code += ".data\n";
			status.code += status.vtable_data;
			status.code += ".text\n";
		}
		// Every string literal's bytes live in the shared literal section:
		// emit_strdup skips a pointer inside it (the bytes are shared, never
		// copied), and free/realloc/String.set already treat section pointers
		// as shared read-only data (a64_empty_string_runtime).
		if (
			(status.strings && status.strings.size > 0) ||
			(status.static_literals && status.static_literals.size > 0)
		) {
			status.code += `\n${A64_LIT_SECTION}\n`;
			for (const [label, value] of status.strings ?? []) {
				status.code += `${label}: .asciz ${escape_asciz(value)}\n`;
			}
			for (const [label, value] of status.static_literals ?? []) {
				status.code += `${label}: .asciz ${escape_asciz(value)}\n`;
			}
			status.code += `.text\n`;
		}
		if (status.float_literals && status.float_literals.size > 0) {
			status.code += "\n.p2align 2\n";
			for (const [label, value] of status.float_literals) {
				status.code += `${label}: .double ${value}\n`;
			}
		}
		// Generate _string_interpolate_N helpers for aarch64. Shared runtime:
		// the system TU pre-emits arities 1..7 (plus its own), but it cannot
		// enumerate every USER arity — so the user TU defines its own arities
		// past 7 (local symbols bind its intra-TU `bl` references; the C
		// backend makes the same split, see build_c/build_root_node.ts).
		const emit_mode = status.emit_mode ?? "all";
		let interpolate_lengths: number[];
		if (emit_mode === "user") {
			interpolate_lengths = Array.from(status.interpolate_string_counts).filter((n) => n > 7);
		} else if (emit_mode === "system") {
			interpolate_lengths = Array.from(
				new Set([...status.interpolate_string_counts, 1, 2, 3, 4, 5, 6, 7]),
			).sort((a, b) => a - b);
		} else {
			interpolate_lengths = Array.from(status.interpolate_string_counts);
		}
		for (const length of interpolate_lengths) {
			status.code += `\n.p2align 2\n`;
			// In the system TU these are referenced by the user TU, so export
			// them (build_function_node already globalizes real functions via
			// its `_alias` mechanism; these tail helpers are emitted directly).
			if (emit_mode === "system") {
				status.code += `.globl _string_interpolate_${length}\n`;
			}
			status.code += `_string_interpolate_${length}:\n`;
			status.code += `stp x29, x30, [sp, #-16]!\n`;
			status.code += `mov x29, sp\n`;
			// Fat-string ABI: pattern = (x0 ptr, x1 len); arg_i = (ptr, len)
			// register pairs starting at x2. SINGLE PASS, EXACT SIZE — no
			// snprintf: every `%s` is two pattern bytes expanding to the
			// argument's byte length, so total = pattern.len - 2*N + Σ
			// arg.len is known from the fat pairs alone. One malloc, then a
			// copy walk over the pattern (literal bytes verbatim, `%s`
			// replaced by the next argument's bytes). Frame: each arg's pair
			// at [i*8] (ptr) / [(N+i)*8] (len), then total / buf / pat ptr /
			// pat len.
			const argp = (i: number) => i * 8;
			const argl = (i: number) => (length + i) * 8;
			const total_off = length * 16;
			const buf_off = total_off + 8;
			const pat_off = total_off + 16;
			const patlen_off = total_off + 24;
			const frame = Math.ceil((length * 16 + 32) / 16) * 16;
			status.code += `sub sp, sp, #${frame}\n`;
			status.code += `str x0, [sp, #${pat_off}]\n`;
			status.code += `str x1, [sp, #${patlen_off}]\n`;
			const pairRegs = [
				["x2", "x3"],
				["x4", "x5"],
				["x6", "x7"],
			];
			for (let i = 0; i < length && i < pairRegs.length; i++) {
				status.code += `str ${pairRegs[i][0]}, [sp, #${argp(i)}]\n`;
				status.code += `str ${pairRegs[i][1]}, [sp, #${argl(i)}]\n`;
			}
			// Pairs past x7 arrived in the caller's outgoing area: at the bl,
			// pair k (k >= 3) sits at [caller_sp + (k-3)*16]. Inside the
			// helper, x29 = entry_sp - 16 (the stp push), so the pair is at
			// [x29, #(16 + (k-3)*16)].
			for (let i = 3; i < length; i++) {
				status.code += `ldr x9, [x29, #${16 + (i - 3) * 16}]\n`;
				status.code += `str x9, [sp, #${argp(i)}]\n`;
				status.code += `ldr x9, [x29, #${24 + (i - 3) * 16}]\n`;
				status.code += `str x9, [sp, #${argl(i)}]\n`;
			}
			// total = pattern.len - 2*N + Σ arg.len
			status.code += `ldr x9, [sp, #${patlen_off}]\n`;
			status.code += `sub x9, x9, #${2 * length}\n`;
			for (let i = 0; i < length; i++) {
				status.code += `ldr x10, [sp, #${argl(i)}]\n`;
				status.code += `add x9, x9, x10\n`;
			}
			status.code += `str x9, [sp, #${total_off}]\n`;
			status.code += `add x0, x9, #1\n`;
			emit_string_malloc(status);
			status.code += `str x0, [sp, #${buf_off}]\n`;
			// Copy walk: src = pattern.ptr .. +pattern.len, dst = buf,
			// ai = next argument index.
			status.code += `ldr x9, [sp, #${pat_off}]\n`;
			status.code += `ldr x10, [sp, #${patlen_off}]\n`;
			status.code += `add x10, x9, x10\n`;
			status.code += `ldr x11, [sp, #${buf_off}]\n`;
			status.code += `mov x12, #0\n`;
			status.code += `.Lsi_loop_${length}:\n`;
			status.code += `cmp x9, x10\n`;
			status.code += `b.ge .Lsi_done_${length}\n`;
			status.code += `ldrb w13, [x9]\n`;
			status.code += `mov w14, #37\n`; // '%'
			status.code += `cmp w13, w14\n`;
			status.code += `b.ne .Lsi_lit_${length}\n`;
			status.code += `add x15, x9, #1\n`;
			status.code += `cmp x15, x10\n`;
			status.code += `b.ge .Lsi_lit_${length}\n`;
			status.code += `ldrb w13, [x15]\n`;
			status.code += `mov w14, #115\n`; // 's'
			status.code += `cmp w13, w14\n`;
			status.code += `b.ne .Lsi_lit_${length}\n`;
			status.code += `cmp x12, #${length}\n`;
			status.code += `b.ge .Lsi_lit_${length}\n`;
			status.code += `ldr x13, [sp, x12, lsl #3]\n`; // arg ptr
			status.code += `add x15, x12, #${length}\n`;
			status.code += `ldr x14, [sp, x15, lsl #3]\n`; // arg len
			status.code += `.Lsi_acopy_${length}:\n`;
			status.code += `cbz x14, .Lsi_adone_${length}\n`;
			status.code += `ldrb w15, [x13]\n`;
			status.code += `strb w15, [x11]\n`;
			status.code += `add x13, x13, #1\n`;
			status.code += `add x11, x11, #1\n`;
			status.code += `sub x14, x14, #1\n`;
			status.code += `b .Lsi_acopy_${length}\n`;
			status.code += `.Lsi_adone_${length}:\n`;
			status.code += `add x12, x12, #1\n`;
			status.code += `add x9, x9, #2\n`;
			status.code += `b .Lsi_loop_${length}\n`;
			status.code += `.Lsi_lit_${length}:\n`;
			// Reload: the placeholder check above may have left the NEXT
			// byte in w13 (a '%' not followed by 's' is a literal percent).
			status.code += `ldrb w13, [x9]\n`;
			status.code += `strb w13, [x11]\n`;
			status.code += `add x11, x11, #1\n`;
			status.code += `add x9, x9, #1\n`;
			status.code += `b .Lsi_loop_${length}\n`;
			status.code += `.Lsi_done_${length}:\n`;
			status.code += `strb wzr, [x11]\n`;
			// Return the fat pair: x0 = buf, x1 = actual rendered length.
			status.code += `ldr x0, [sp, #${buf_off}]\n`;
			status.code += `sub x1, x11, x0\n`;
			status.code += `add sp, sp, #${frame}\n`;
			status.code += `ldp x29, x30, [sp], #16\n`;
			status.code += `ret\n`;
		}
		// Writer-form interpolation helpers (PERF_PLAN items 10/8
		// remainder): one per kind-mix the TU calls
		// (`_string_interpolate_<arity>_<kinds>` — per-argument kinds after
		// the arity: s = fat string pair, i = signed int, u = unsigned int,
		// f = float bits). Every numeric argument renders into the helper's
		// own frame scratch — the append_int digit loop (magnitude via the
		// two's-complement negate, so INT64_MIN is exact), ONE `%f`
		// snprintf per float (the item's hand-rolled-`%f` exclusion) — and
		// then every argument walks as a (ptr, len) pair: the unsuffixed
		// helper's copy walk, unchanged. Numeric args consume ONE incoming
		// slot (the raw value); the slot map mirrors the call site's.
		// Each mix helper is per-TU-local (never .globl) because the system
		// TU cannot enumerate mixes — a user TU's mix binds its own local
		// definition, exactly like arities past 7.
		for (const mixed_name of [...status.interpolate_mixed].sort()) {
			const { arity, kinds } = parse_interp_name(mixed_name);
			if (!kinds || kinds.length !== arity) continue;
			status.code += `\n.p2align 2\n`;
			status.code += `${mixed_name}:\n`;
			status.code += `stp x29, x30, [sp, #-16]!\n`;
			status.code += `mov x29, sp\n`;
			// Frame: [sp+0] is snprintf's variadic double slot (the outgoing
			// argument area at a `bl` starts at sp), then arg pair homes at
			// [HOME + i*8] (ptr) / [HOME + (N+i)*8] (len) — the unsuffixed
			// walk's convention — then total/buf/pat/patlen, one 8-byte value
			// spill per numeric argument, one 32-byte int render scratch per
			// int argument (each pair home points into its own scratch — a
			// shared scratch would be overwritten by the next render), and one
			// 368-byte float render scratch per float.
			const HOME = 8;
			const argp = (i: number) => HOME + i * 8;
			const argl = (i: number) => HOME + (arity + i) * 8;
			const total_off = HOME + arity * 16;
			const buf_off = total_off + 8;
			const pat_off = total_off + 16;
			const patlen_off = total_off + 24;
			const slot_of: number[] = [];
			let s = 2;
			for (const k of kinds) {
				slot_of.push(s);
				s += k === "s" ? 2 : 1;
			}
			const int_index_of = new Map<number, number>(); // arg index → numeric spill ordinal
			let float_count = 0;
			kinds.forEach((k, i) => {
				if (k === "i" || k === "u" || k === "f") {
					if (k === "f") float_count++;
					int_index_of.set(i, int_index_of.size);
				}
			});
			// Every numeric argument (int or float) has an 8-byte home and a
			// 32-byte render scratch slot, indexed by its numeric ordinal; the
			// float render scratches follow. (Sizing these by the INT count
			// alone put the first float scratch over the numeric homes, so a
			// second numeric argument was read back from rendered text.)
			const numeric_count = int_index_of.size;
			const int_home = (i: number) => total_off + 32 + int_index_of.get(i)! * 8;
			const itmp = (i: number) => total_off + 32 + numeric_count * 8 + int_index_of.get(i)! * 32;
			const fscratch_base = total_off + 32 + numeric_count * 40;
			const fscratch = (ordinal: number) => fscratch_base + ordinal * 368;
			const frame = Math.ceil((fscratch_base + float_count * 368) / 16) * 16;
			const incoming = (slot: number): string =>
				slot <= 7 ? `x${slot}` : `[x29, #${16 + (slot - 8) * 8}]`;
			status.code += `sub sp, sp, #${frame}\n`;
			status.code += `str x0, [sp, #${pat_off}]\n`;
			status.code += `str x1, [sp, #${patlen_off}]\n`;
			// Spill every incoming argument to its frame home first — the
			// render pass runs bl (snprintf), which clobbers x0-x18.
			for (let i = 0; i < arity; i++) {
				const k = kinds[i];
				const slot = slot_of[i];
				if (k === "s") {
					// A pair can STRADDLE the register/outgoing boundary (ptr in
					// x7, len in the caller's outgoing area) — resolve each half
					// independently.
					if (slot <= 7) {
						status.code += `str x${slot}, [sp, #${argp(i)}]\n`;
					} else {
						status.code += `ldr x9, [x29, #${16 + (slot - 8) * 8}]\n`;
						status.code += `str x9, [sp, #${argp(i)}]\n`;
					}
					if (slot + 1 <= 7) {
						status.code += `str x${slot + 1}, [sp, #${argl(i)}]\n`;
					} else {
						status.code += `ldr x9, [x29, #${16 + (slot + 1 - 8) * 8}]\n`;
						status.code += `str x9, [sp, #${argl(i)}]\n`;
					}
				} else {
					const home = int_home(i);
					const src = incoming(slot);
					if (slot <= 7) {
						status.code += `str ${src}, [sp, #${home}]\n`;
					} else {
						status.code += `ldr x9, ${src}\n`;
						status.code += `str x9, [sp, #${home}]\n`;
					}
				}
			}
			// Length + render pass: total = pattern.len - 2N + Σ lens; every
			// arg leaves a (ptr, len) pair in its home slots.
			status.code += `ldr x9, [sp, #${patlen_off}]\n`;
			status.code += `sub x9, x9, #${2 * arity}\n`;
			status.code += `str x9, [sp, #${total_off}]\n`;
			const lbl = (part: string, i: number) => `.Lsi_${part}_${mixed_name.substring(1)}_${i}`;
			for (let i = 0; i < arity; i++) {
				const k = kinds[i];
				if (k === "s") {
					status.code += `ldr x9, [sp, #${argl(i)}]\n`;
					status.code += `ldr x10, [sp, #${total_off}]\n`;
					status.code += `add x9, x9, x10\n`;
					status.code += `str x9, [sp, #${total_off}]\n`;
					continue;
				}
				const home = int_home(i);
				if (k === "f") {
					// float ordinal: count of 'f' args before i
					let ford = 0;
					for (let j = 0; j < i; j++) if (kinds[j] === "f") ford++;
					status.code += `ldr x9, [sp, #${home}]\n`;
					status.code += `fmov d0, x9\n`;
					status.code += `str d0, [sp, #0]\n`;
					status.code += `add x0, sp, #${fscratch(ford)}\n`;
					status.code += `mov x1, #360\n`;
					status.code += `adr x2, .Lsi_ffmt_${mixed_name.substring(1)}\n`;
					status.code += `bl _snprintf\n`;
					status.code += `str x0, [sp, #${argl(i)}]\n`;
					status.code += `add x9, sp, #${fscratch(ford)}\n`;
					status.code += `str x9, [sp, #${argp(i)}]\n`;
					status.code += `ldr x9, [sp, #${argl(i)}]\n`;
					status.code += `ldr x10, [sp, #${total_off}]\n`;
					status.code += `add x9, x9, x10\n`;
					status.code += `str x9, [sp, #${total_off}]\n`;
					continue;
				}
				// i / u: the append_int digit loop into the argument's own
				// scratch, rendered backward from its end; the pair home
				// takes (rendered position, length).
				status.code += `ldr x9, [sp, #${home}]\n`;
				status.code += `add x10, sp, #${itmp(i) + 24}\n`;
				status.code += `mov x11, x9\n`;
				if (k === "i") {
					status.code += `tbz x9, #63, ${lbl("pos", i)}\n`;
					status.code += `neg x11, x11\n`;
					status.code += `${lbl("pos", i)}:\n`;
				}
				status.code += `mov x12, x11\n`;
				// Two digits per step, no udiv: v / 100 = umulh(v >> 2, m) >> 2
				// with m = 0x28F5C28F5C28F5C3, and a pair r (0..99) splits as
				// tens = (r * 103) >> 10, ones = r - tens * 10.
				status.code += `movz x13, #0xF5C3\n`;
				status.code += `movk x13, #0x5C28, lsl #16\n`;
				status.code += `movk x13, #0xC28F, lsl #32\n`;
				status.code += `movk x13, #0x28F5, lsl #48\n`;
				status.code += `mov x16, #100\n`;
				status.code += `mov x17, #103\n`;
				status.code += `mov x5, #10\n`;
				status.code += `cmp x12, #100\n`;
				status.code += `b.lo ${lbl("tail", i)}\n`;
				status.code += `${lbl("digit", i)}:\n`;
				status.code += `lsr x14, x12, #2\n`;
				status.code += `umulh x14, x14, x13\n`;
				status.code += `lsr x14, x14, #2\n`;
				status.code += `msub x15, x14, x16, x12\n`;
				status.code += `mul x3, x15, x17\n`;
				status.code += `lsr x3, x3, #10\n`;
				status.code += `msub x4, x3, x5, x15\n`;
				status.code += `add x4, x4, #48\n`;
				status.code += `add x3, x3, #48\n`;
				status.code += `strb w4, [x10, #-1]!\n`;
				status.code += `strb w3, [x10, #-1]!\n`;
				status.code += `mov x12, x14\n`;
				status.code += `cmp x12, #100\n`;
				status.code += `b.hs ${lbl("digit", i)}\n`;
				status.code += `${lbl("tail", i)}:\n`;
				status.code += `cmp x12, #10\n`;
				status.code += `b.lo ${lbl("one", i)}\n`;
				status.code += `mul x3, x12, x17\n`;
				status.code += `lsr x3, x3, #10\n`;
				status.code += `msub x4, x3, x5, x12\n`;
				status.code += `add x4, x4, #48\n`;
				status.code += `add x3, x3, #48\n`;
				status.code += `strb w4, [x10, #-1]!\n`;
				status.code += `strb w3, [x10, #-1]!\n`;
				status.code += `b ${lbl("sign", i)}\n`;
				status.code += `${lbl("one", i)}:\n`;
				status.code += `add x4, x12, #48\n`;
				status.code += `strb w4, [x10, #-1]!\n`;
				status.code += `${lbl("sign", i)}:\n`;
				if (k === "i") {
					status.code += `tbz x9, #63, ${lbl("store", i)}\n`;
					status.code += `sub x10, x10, #1\n`;
					status.code += `mov w15, #45\n`;
					status.code += `strb w15, [x10]\n`;
					status.code += `${lbl("store", i)}:\n`;
				}
				status.code += `add x13, sp, #${itmp(i) + 24}\n`;
				status.code += `sub x13, x13, x10\n`;
				status.code += `str x10, [sp, #${argp(i)}]\n`;
				status.code += `str x13, [sp, #${argl(i)}]\n`;
				status.code += `ldr x9, [sp, #${argl(i)}]\n`;
				status.code += `ldr x10, [sp, #${total_off}]\n`;
				status.code += `add x9, x9, x10\n`;
				status.code += `str x9, [sp, #${total_off}]\n`;
			}
			status.code += `ldr x0, [sp, #${total_off}]\n`;
			status.code += `add x0, x0, #1\n`;
			emit_string_malloc(status);
			status.code += `str x0, [sp, #${buf_off}]\n`;
			// Copy walk — identical to the unsuffixed helper's: every arg is
			// a (ptr, len) pair by now.
			status.code += `ldr x9, [sp, #${pat_off}]\n`;
			status.code += `ldr x10, [sp, #${patlen_off}]\n`;
			status.code += `add x10, x9, x10\n`;
			status.code += `ldr x11, [sp, #${buf_off}]\n`;
			status.code += `mov x12, #0\n`;
			status.code += `add x16, sp, #${HOME}\n`;
			status.code += `.Lsi_loop_${mixed_name.substring(1)}:\n`;
			status.code += `cmp x9, x10\n`;
			status.code += `b.ge .Lsi_done_${mixed_name.substring(1)}\n`;
			status.code += `ldrb w13, [x9]\n`;
			status.code += `mov w14, #37\n`;
			status.code += `cmp w13, w14\n`;
			status.code += `b.ne .Lsi_lit_${mixed_name.substring(1)}\n`;
			status.code += `add x15, x9, #1\n`;
			status.code += `cmp x15, x10\n`;
			status.code += `b.ge .Lsi_lit_${mixed_name.substring(1)}\n`;
			status.code += `ldrb w13, [x15]\n`;
			status.code += `mov w14, #115\n`;
			status.code += `cmp w13, w14\n`;
			status.code += `b.ne .Lsi_lit_${mixed_name.substring(1)}\n`;
			status.code += `cmp x12, #${arity}\n`;
			status.code += `b.ge .Lsi_lit_${mixed_name.substring(1)}\n`;
			status.code += `ldr x13, [x16, x12, lsl #3]\n`;
			status.code += `add x15, x12, #${arity}\n`;
			status.code += `ldr x14, [x16, x15, lsl #3]\n`;
			status.code += `.Lsi_acopy_${mixed_name.substring(1)}:\n`;
			status.code += `cbz x14, .Lsi_adone_${mixed_name.substring(1)}\n`;
			status.code += `ldrb w15, [x13]\n`;
			status.code += `strb w15, [x11]\n`;
			status.code += `add x13, x13, #1\n`;
			status.code += `add x11, x11, #1\n`;
			status.code += `sub x14, x14, #1\n`;
			status.code += `b .Lsi_acopy_${mixed_name.substring(1)}\n`;
			status.code += `.Lsi_adone_${mixed_name.substring(1)}:\n`;
			status.code += `add x12, x12, #1\n`;
			status.code += `add x9, x9, #2\n`;
			status.code += `b .Lsi_loop_${mixed_name.substring(1)}\n`;
			status.code += `.Lsi_lit_${mixed_name.substring(1)}:\n`;
			status.code += `ldrb w13, [x9]\n`;
			status.code += `strb w13, [x11]\n`;
			status.code += `add x11, x11, #1\n`;
			status.code += `add x9, x9, #1\n`;
			status.code += `b .Lsi_loop_${mixed_name.substring(1)}\n`;
			status.code += `.Lsi_done_${mixed_name.substring(1)}:\n`;
			status.code += `strb wzr, [x11]\n`;
			status.code += `ldr x0, [sp, #${buf_off}]\n`;
			status.code += `sub x1, x11, x0\n`;
			status.code += `add sp, sp, #${frame}\n`;
			status.code += `ldp x29, x30, [sp], #16\n`;
			status.code += `ret\n`;
			// The %f format string — data after the ret (nothing falls
			// through into it), pc-relative adjacent for the adr.
			status.code += `.Lsi_ffmt_${mixed_name.substring(1)}: .asciz "%f"\n`;
		}
		// Large-frame access shims — rewrite out-of-range `[x29, #imm]`,
		// `add xN, x29, #imm`, and `sub/add sp, sp, #imm` forms (a >= 16 KB
		// local array pushes frame offsets past the imm12 encodings; the
		// function would not assemble). Must run BEFORE the optimization
		// pipeline: no later pass should see an out-of-range form, and the
		// x16/x17-claiming passes then see the x17 scratch in their
		// text-liveness validations and refuse to claim it (see
		// asm_large_frame.ts).
		// User symbols named like registers (`func b1`) or C symbols — see asm_register_labels.ts.
		status.code = rename_register_labels(status.code, user_globals(root));
		// The passes below share ONE line array (asm_lines.ts): a pass returns
		// its input array itself when it changed nothing, and a changed
		// result is flattened (a pass may splice several lines into one
		// entry, which the old text hand-off split apart).
		let asm = split_lines(status.code);
		const unoptimized = !!status.debug && !options.optimize;
		const step = (name: string, pass: (lines: string[]) => string[]): void => {
			ASM_PASS_NAMES.add(name);
			if (skips_pass(name, unoptimized)) return;
			const next = pass(asm);
			if (next !== asm) asm = flat_lines(next);
			asm = free_scratch(asm);
		};
		set_tail_targets(new Set());
		// Calls to pass-through foreign adapters call the C symbol directly
		// (asm_foreign_direct.ts) — first, so the prune below drops the
		// adapters nothing else references.
		step("foreign_direct_calls_lines", foreign_direct_calls_lines);
		// Drop the functions `main` can't reach before anything analyzes
		// them (asm_prune_functions.ts). Whole programs only: a split build's
		// halves call each other. The companion's C (a GUI program's ObjC
		// included) names each function it calls back, so its text is a root.
		// The user half of a split build too: it calls into the system object,
		// never the other way (the system object's only undefined symbols are
		// libc's and its own companion's), so what the user half's roots don't
		// reach is dead. Without this it carried every method of every generic
		// instance it used (a 7-test program: 46,000 lines, mostly unused Map
		// methods) through the whole pipeline below. The system half stays
		// whole: it is a library, and every symbol in it is a root.
		if (status.emit_mode === "all" || status.emit_mode === "user") {
			const roots = companion_references(status);
			// The program's own functions stay whether or not main calls
			// them; only library code is pruned.
			const user = user_symbols(root);
			const is_user = (label: string): boolean =>
				user.names.has(label) || user.prefixes.some((p) => label.startsWith(p));
			step("prune_unreachable", (lines: string[]): string[] => {
				return prune_unreachable_functions_lines(lines, roots, is_user);
			});
		}
		// Nothing makes a weak handle: destroys needn't look for one. Whole
		// programs only, as for C (drop_unneeded_weak_invalidates).
		if (status.emit_mode === "all" && status.weak_runtime_emitted) {
			const c_text =
				(status.file_scope_c ?? "") +
				status.headers +
				(status.c_companion_functions ?? []).map((f) => f.raw_code).join("\n");
			step("drop_weak_guards", (lines: string[]): string[] => {
				if (registers_weak_handles(c_text) || lines.some(registers_weak_handles)) return lines;
				return drop_weak_guards_lines(lines);
			});
		}
		// Mach-O drops `L`-prefixed symbols (`struct LRU`'s methods): give
		// those functions `_`-prefixed labels (asm_macho_labels.ts). After the
		// prune, which keys the program's own functions on their source names.
		if (is_macho_platform(status.platform))
			step("rename_macho_local_functions_lines", rename_macho_local_functions_lines);
		// Panics wait at the end of their function (see asm_cold_panics.ts).
		const panics = new ColdPanics();
		step("park_panics_lines", (lines) => panics.park(lines));
		start_scratch(panics);
		step("rewrite_large_frame_offsets_lines", rewrite_large_frame_offsets_lines);
		// Release mode: run the optimization pipeline over the whole
		// aarch64 program (constant folding/propagation, dead-branch folding,
		// strength reduction, dead-code elimination, peepholes). This is the
		// asm-level equivalent of the clang -O2 the C backend receives at
		// link time — the .s is assembled verbatim, so the passes must be
		// done in-codegen. Runs before audit wrapping so the `bl _malloc`
		// rewrites below see unmodified call sites.
		if (options.optimize) {
			step("optimize_asm_lines", optimize_asm_lines);
		}
		// Phase-2 IR pass: frame-slot forwarding + dead-store elimination on
		// the lifted assembly. Runs unconditionally so every build (and every
		// test binary) exercises it; the validator below then re-checks the
		// rewritten text.
		step("optimize_frame_slots_lines", optimize_frame_slots_lines);
		// Widen-mask elimination — `and xN, xN, #0xFF` after a zero-
		// extending `ldrb wN` (the char→int comparison promotion) is an
		// identity; tracked via per-register zero-extension facts.
		step("eliminate_redundant_widen_masks_lines", eliminate_redundant_widen_masks_lines);
		// Phase-2 sibling: float-bits forwarding — collapses the d0 call
		// protocol's `fmov xN, dM … fmov dK, xN` crossings into direct
		// d↔d moves (see asm_opt.ts). Same unconditional/validated contract.
		step("run_float_forwarding_lines", run_float_forwarding_lines);
		// Duplicate-FPR-load elimination + single-arm float conditional-select
		// conversion (see asm_load_cse.ts) — the scalar min-reduction idiom's
		// duplicated `buf.load_float(l)` operands had no CSE off the peel
		// path, and its `if s < acc` select was a branchy fcmp+branch+fmov.
		// Straight-line, label- and store-invalidated, validated below.
		step("eliminate_duplicate_fpr_loads_lines", eliminate_duplicate_fpr_loads_lines);
		step("convert_float_selects_lines", convert_float_selects_lines);
		// Dead copy-mv elimination — prunes `mov xD, xS` whose
		// destination is never read (the x0 value protocol's staging
		// leftovers, e.g. the `.at()` contract marker when the following
		// field hop reads the pinned register directly).
		step("eliminate_dead_copy_moves_lines", eliminate_dead_copy_moves_lines);
		// Loop-carried slot promotion — renames an innermost call-free
		// loop's read+write frame slots (the carry slots the allocator
		// cannot hold: live into the header, low raw reads, function-wide
		// pool exhaustion) into caller-saved scratch registers, syncing at
		// the entry and the exits, and collapses the flag-form carry
		// increment to `cinc`.
		// Loop-carried slot promotion — renames an innermost call-free
		// loop's read+write frame slots (the carry slots the allocator
		// cannot hold: live into the header, low raw reads, function-wide
		// pool exhaustion) into caller-saved scratch registers, syncing at
		// the entry and the exits, and collapses the flag-form carry
		// increment to `cinc`.
		// Splice parameter re-homing — an inline splice's x19–x22 park with
		// its push/pop pair becomes a free caller-saved register when the
		// region is call-free and single-entry (asm_splice_regs.ts).
		// Tiny leaf calls — a `bl` to a straight-line, register-only leaf
		// (default constructors) becomes its body (asm_leaf_call_inline.ts).
		// First, so the splice and leaf-slot passes see the call-free hosts.
		step("logical_value_lines", logical_value_lines);
		if (!options.trace) step("inline_tiny_leaf_calls_lines", inline_tiny_leaf_calls_lines);
		// Splice frame slots — a free-function splice's frame-homed string /
		// ref params ride spare caller-saved registers through a call-free
		// region (asm_splice_slots.ts).
		step("rehome_splice_slots_lines", rehome_splice_slots_lines);
		step("rehome_splice_registers_lines", rehome_splice_registers_lines);
		// Leaf read-only slots — a call-free function's prologue-spilled,
		// never-rewritten slot rides a spare caller-saved register for the
		// whole body (asm_leaf_param_regs.ts).
		step("keep_leaf_slots_in_registers_lines", keep_leaf_slots_in_registers_lines);
		step("keep_call_slots_in_registers_lines", keep_call_slots_in_registers_lines);
		step("promote_loop_slots_lines", promote_loop_slots_lines);
		// Remaining whole-word slots ride a scratch register over their
		// call-free live ranges (asm_slot_scratch.ts).
		step("keep_slots_in_scratch_lines", keep_slots_in_scratch_lines);
		// Copy coalescing + derivation memoization — substitutes read
		// operands through register copies (the x0 staging protocol's
		// writeback moves) and deletes redundant receiver-path
		// re-derivations within a straight-line region (the flag-form
		// carry `if` emits no branch, so accessor pairs share one region
		// the statement-level pins cannot span).
		// A pair moved right after its load is loaded there (see
		// asm_pair_load_rename.ts).
		step("pair_load_rename_lines", pair_load_rename_lines);
		step("coalesce_copies_lines", coalesce_copies_lines);
		// Loop-invariant branch if-conversion (ASM_PLAN_7 tranche 1) — a
		// two-arm if-diamond inside a validated cycle whose arms differ by
		// ONE operand, with the predicate and both operands never defined
		// in the cycle, merges to a single arm reading a select register
		// materialized once before the header (`cmp` + `csel` — or a
		// once-only mov pair for immediate operands). Kills the
		// per-iteration compare + branch + arm cost (the spectral-norm
		// `if transpose` receipt: 100% of samples in the j-loop). The
		// merge also turns the cycle label-clean, so the dead-cycle-mv
		// pass below can price the staging moves the diamond used to
		// shield.
		step("convert_loop_invariant_branches_lines", convert_loop_invariant_branches_lines);
		// Constant rematerialization (ASM_PLAN_7 tranche 4) — float
		// literal-pool loads (`adr xN, _float_op_K` + `ldr dM, [xN]`)
		// become `fmov dM, #imm` (in place when the address staging register
		// provably dies with the pair), in-cycle fmov immediates hoist to
		// the preheader under a fresh d-register (clang's once-per-loop
		// materialization), and `ldr xN, =K` literal-pool loads in
		// movz/movn range become mov immediates. Kills the per-iteration
		// memory-materialized constant tax (the spectral-norm `1.0`
		// receipt).
		step("rematerialize_constants_lines", rematerialize_constants_lines);
		// Stack-staging elision (ASM_PLAN_7 tranche 5) — the emitter's
		// push/pop staging pairs around computed indexes (`mov x1, x25` +
		// `str x1, [sp, #-16]!` … `ldr x1, [sp], #16` + read) elide to a
		// direct read of the register-resident source when the shape is
		// exact: nothing between mov and consumer touches xS/sp or redefines
		// xV, and exact liveness proves xS dead after the consumer. Kills
		// the 3-instruction staging tax per index computation (the
		// spectral-norm receipt, ×2 paths).
		step("elide_stack_staging_lines", elide_stack_staging_lines);
		// Pointer-walk strength reduction (ASM_PLAN_7 tranche 6) — inside a
		// validated cycle, a loop-invariant base indexed by the induction
		// at a fixed scale (`[base, j, lsl #3]`) rewrites to a walked
		// register: preheader `add w, base, j, lsl #k`, body accesses
		// become unscaled `[w]`, and the latch adds a `w += stride` bump
		// tracking the induction (clang's exact walked form — the index
		// arithmetic leaves the loop body's memory ops entirely).
		step("reduce_pointer_walks_lines", reduce_pointer_walks_lines);
		// Carry-chain fold (PERFORMANCE §7 item 12) — `cset xT, cc` … `add xD,
		// xA, xT` with no flag write, label or branch between becomes `cinc
		// xD, xA, cc`; the cset goes when exact liveness proves xT dead.
		// Multi-limb adds/subs read the carry straight from the flags.
		step("fold_cset_cinc_lines", fold_cset_cinc_lines);
		// Logical-immediate fold — `mov xK, #imm` + `and|orr|eor xD, xN, xK`
		// becomes the immediate form when imm is an encodable bitmask (a
		// staged 0x80000000 would otherwise cost movz+movk+orr after the
		// large-immediate expansion below); the mov goes when xK is dead.
		step("fold_logical_immediates_lines", fold_logical_immediates_lines);
		// Address arithmetic into addressing modes (asm_addr_fold.ts).
		step("fold_address_arithmetic_lines", fold_address_arithmetic_lines);
		// ×2 loop unrolling (ASM_PLAN_7 tranche 8) — validated straight-line
		// cycles duplicate [body, guard] with the header label hoisted below
		// a pre-guard copy: identical guard evaluations at identical
		// sequential points, both copies keeping their own induction
		// increment, for every trip count. Amortizes the guard overhead
		// across the two copies of the body.
		step("unroll_loops_x2_lines", unroll_loops_x2_lines);
		// Dead staging-mv elimination inside validated loop cycles —
		// prunes `mov xD, xS` whose destination exact-CFG liveness proves
		// dead (the per-statement emission's protocol staging whose
		// consumer reads the source register directly; the coalescer only
		// deletes moves it substituted). Cycle-scoped so the rest of each
		// function keeps its text (the measured-loss convention of the
		// function-wide dead-mv pass).
		// Constant-index addressing — `mov x1, #k` + `[x9, x1, lsl #3]`
		// (and a frame base `add x9, x29, #off`) fold to the immediate form
		// `[x29, #off+8k]`; the staging defs go when exact liveness says
		// their registers die (see asm_const_index.ts).
		// Unreferenced local labels go first: the block-local and in-loop
		// passes below stop at every label, live or not (see
		// asm_dead_labels.ts).
		// Jump threading (a branch to a lone `b X` goes to X; unreachable
		// code and jumps to the next line go) around the label drop, whose
		// removals open more unreachable runs (see asm_jump_thread.ts).
		step("thread_jumps_lines", thread_jumps_lines);
		step("drop_dead_labels_lines", drop_dead_labels_lines);
		step("thread_jumps_lines", thread_jumps_lines);
		step("fold_constant_indexes_lines", fold_constant_indexes_lines);
		// Store-to-load forwarding — a load from the exact address the
		// last store wrote (no memory write, label or branch between)
		// takes the stored register instead (see asm_store_forward.ts).
		// After the index fold so `[x9, x1, lsl #3]` pairs share one
		// spelling, before the dead-move pass that drops the new movs.
		step("forward_stores_to_loads_lines", forward_stores_to_loads_lines);
		step("eliminate_dead_cycle_moves_lines", eliminate_dead_cycle_moves_lines);
		// Dead FP values + dead frame stores (PERFORMANCE §7 item 16) —
		// pinned-float home-slot syncs, never-read SLP lane syncs, and the
		// d0 staging copies, priced by a whole-function liveness over FP
		// registers and the (provably private) frame's slots.
		step("eliminate_dead_fp_values_lines", eliminate_dead_fp_values_lines);
		// Branch-over-branch inversion — `b.cc L1; b L2; L1:` becomes
		// `b.!cc L2; L1:` (see asm_branch_invert.ts). Late, so the loop and
		// cycle matchers above still see the emitted guard shapes.
		step("invert_branch_over_branch_lines", invert_branch_over_branch_lines);
		// Late read-only slot promotion — the address fold above turned the
		// inlined accessors' frame-receiver derivations into plain slot
		// reads, so a local struct's fields read in a call-free loop hoist
		// (asm_loop_promote.ts). Before rotation, which reshapes the
		// cycles it matches.
		step("promote_loop_slots_late_lines", promote_loop_slots_late_lines);
		// Loop rotation — a top-tested loop's header is copied to the
		// bottom so each iteration runs one inverted test instead of the
		// test plus the back-edge `b` (see asm_loop_rotate.ts). After the
		// inversion, which simplifies the exit tests it keys on.
		step("merge_value_tests_lines", merge_value_tests_lines);
		step("rotate_loops_lines", rotate_loops_lines);
		step("duplicate_loop_headers_lines", duplicate_loop_headers_lines);
		// Push/pop forwarding — a value pushed and popped on a straight line
		// becomes a register move (see asm_push_pop.ts). After rotation,
		// which copies the range loop's stack-staged test into the body.
		step("push_pop_forward_lines", push_pop_forward_lines);
		// Pushes that only borrow a register for a few lines borrow a scratch
		// one instead (see asm_push_scratch.ts).
		step("push_scratch_lines", push_scratch_lines);
		// So does a value pushed across an inlined loop (see
		// asm_push_loops.ts).
		step("push_loops_lines", push_loops_lines);
		// Panics with a label can move now, where no pushes around them are left.
		step("park_labelled_panics_lines", (lines) => panics.park_labelled(lines));
		// A second forwarding round: the dead-move, FP-DCE and rotation
		// passes above leave store/reload pairs adjacent that were not when
		// the first round ran.
		step("forward_stores_to_loads_lines", forward_stores_to_loads_lines);
		// A second slot-to-register round: the first ran before the dead
		// frame addresses (`add xK, x29, #k` left by an inlined `ref`) were
		// dropped, which it has to treat as the frame escaping. The
		// coalescer and the dead-move sweep then fold the new moves.
		// Tail calls — a call followed only by the epilogue becomes the
		// epilogue and a jump, so its function is call-free for the leaf
		// round after it (asm_tail_calls.ts). Here, once the dead frame
		// addresses that would read as the frame escaping are gone.
		step("remove_inline_rebinds_lines", remove_inline_rebinds_lines);
		step("global_copy_prop_lines", global_copy_prop_lines);
		step("eliminate_dead_cycle_moves_lines", eliminate_dead_cycle_moves_lines);
		// Not in a trace, where the callee's time belongs to its caller.
		if (!options.trace) step("tail_calls_lines", tail_calls_lines);
		step("keep_leaf_slots_in_registers_lines", keep_leaf_slots_in_registers_lines);
		step("keep_call_slots_in_registers_lines", keep_call_slots_in_registers_lines);
		step("keep_slots_in_scratch_lines", keep_slots_in_scratch_lines);
		step("coalesce_copies_lines", coalesce_copies_lines);
		step("eliminate_dead_cycle_moves_lines", eliminate_dead_cycle_moves_lines);
		step("fold_address_arithmetic_lines", fold_address_arithmetic_lines);
		step("eliminate_dead_cycle_moves_lines", eliminate_dead_cycle_moves_lines);
		// Float values staged through x0 or the stack stay in d registers
		// (see asm_float_staging.ts).
		step("float_staging_lines", float_staging_lines);
		// A float parked around those (`fmov x1, d8` + push … pop + `fmov d1,
		// x1`) now has a straight line with no other stack traffic, so the
		// forwarding below sees the plain register round trip.
		step("push_pop_forward_lines", push_pop_forward_lines);
		// Float results the late passes stage through x0 for a store.
		step("run_float_forwarding_lines", run_float_forwarding_lines);
		step("eliminate_dead_cycle_moves_lines", eliminate_dead_cycle_moves_lines);
		// The forwarding and register rounds above leave stores nothing reads.
		step("eliminate_dead_fp_values_lines", eliminate_dead_fp_values_lines);
		// Loop-invariant loads — list lengths and data pointers read through a
		// parameter, and float literals, load once before the loop (see
		// asm_field_licm.ts). Then the rounds that fold the moves it leaves and
		// forward the element stores its fixed base registers expose.
		step("field_licm_lines", field_licm_lines);
		step("global_copy_prop_lines", global_copy_prop_lines);
		step("coalesce_copies_lines", coalesce_copies_lines);
		step("forward_stores_to_loads_lines", forward_stores_to_loads_lines);
		step("eliminate_dead_cycle_moves_lines", eliminate_dead_cycle_moves_lines);
		// With the lengths in registers, a chain of bounds tests becomes one
		// (see asm_loop_bounds.ts), and with the data pointers in registers,
		// elements indexed again in the same iteration stay in registers (see
		// asm_element_forward.ts).
		step("loop_bounds_lines", loop_bounds_lines);
		step("element_forward_lines", element_forward_lines);
		step("eliminate_dead_cycle_moves_lines", eliminate_dead_cycle_moves_lines);
		// Large-immediate expansion — `mov xN, #K` with |K| outside the
		// movz/movn encoding range becomes a movz/movk chunk chain. Runs
		// unconditionally and AFTER every optimizer (they pattern-match the
		// plain `mov` form) and before the validators (which accept movz/
		// movk but not the unencodable form).
		step("expand_large_mov_immediates_lines", expand_large_mov_immediates_lines);
		// Far-address expansion — `adr xN, SYM` cannot reach a `.data` label
		// more than 1 MB away (the huge generated allmark tests), so rewrite
		// non-local targets to the `adrp`/`add` page pair. Runs last so the
		// optimizer passes still see the canonical `adr` form.
		step("expand_far_adr_addresses_lines", expand_far_adr_addresses_lines);
		// 64-bit arithmetic folds (PERF_PLAN item 15) — the FOLLOWUP.md trio
		// for pure-Nomen 64-bit math (the Random.next receipt: ~40 emitted
		// instructions vs ~14 raw): immediate shift counts (`mov xR, #N` +
		// `lsr xD, xS, xR` → `lsr xD, xS, #N`), field-value forwarding (a
		// store to [xS, #K] followed by the same slot's reload forwards the
		// stored register), and constant materialization (full-width
		// movz/movk chains → one pc-relative `ldr xN, .LC64_N` whose .quad
		// pool sits right after the function's final ret — adjacent, so the
		// ±1 MB literal reach can never overflow). Runs after
		// expand_large_mov_immediates (the chunk chains exist only after it)
		// and before the validators (which accept the literal ldr form).
		step("fold_64bit_arithmetic_lines", fold_64bit_arithmetic_lines);
		// Shift + low mask → `ubfx`; `mul` + `add`/`sub` → `madd`/`msub`
		// (see asm_arith_fuse.ts). After fold64, which gives the shifts
		// their immediate counts.
		step("arith_fuse_lines", arith_fuse_lines);
		// Unused callee-saved elision — a prologue save of x23–x28 whose
		// register the passes above left with no use (loop-promotion claims
		// that coalescing and dead-move removal emptied) drops with its
		// restores. Runs last, once the final register uses are known.
		// Compare-with-zero branches — `cmp xN, #0` + `b.eq` → `cbz`, a
		// single-bit mask → `tbz`, and a constant that runs into a zero test
		// takes that test's branch (see asm_zero_branch.ts). After every
		// pass that reads the cmp/b.cond shape.
		// One more forwarding round over the final register assignment, then
		// the copies statement-at-a-time emission routes through x0 fold
		// into their neighbours (see asm_copy_fold.ts).
		// Reloads of single-store frame slots across labels take a register
		// that still holds the value (see asm_slot_copies.ts).
		// A pushed value that is a fresh frame-slot reload pops as a reload
		// of the slot instead (asm_slot_push.ts).
		step("rewrite_slot_pushes_lines", rewrite_slot_pushes_lines);
		step("slot_copies_lines", slot_copies_lines);
		step("forward_stores_to_loads_lines", forward_stores_to_loads_lines);
		step("copy_fold_lines", copy_fold_lines);
		// With its copies folded, a value staged through the stack no longer
		// shares its register with what is read in between.
		step("push_pop_forward_lines", push_pop_forward_lines);
		step("park_rest_panics_lines", (lines) => panics.park_rest(lines));
		// The slot passes above leave frame stores nothing reads: drop them
		// before the frame drop looks at the function.
		step("eliminate_dead_fp_values_lines", eliminate_dead_fp_values_lines);
		// Loops over 8-byte elements run two at a time, `if`s and all (see
		// asm_vectorize.ts). Once lengths and buffers sit in registers and
		// before the passes below give the scalar loop its final form.
		step("vectorize_lines", vectorize_lines);
		// Adjacent 64-bit stores to consecutive words of one base become one
		// `stp` (see asm_pair_stores.ts). Before the remaining peepholes,
		// which already support `stp` as a plain store.
		step("pair_stores_lines", pair_stores_lines);
		// Halving and `% 2` of a value that can't be negative, or only tested
		// against zero, lose their sign handling (see asm_sign_fixups.ts).
		step("sign_fixups_lines", sign_fixups_lines);
		// Loads and range checks repeated along a path go (see
		// asm_value_reuse.ts).
		step("value_reuse_lines", value_reuse_lines);
		step("zero_branch_lines", zero_branch_lines);
		// Its `tbz xN, #0` proves a value even.
		step("last_sign_fixups_lines", last_sign_fixups_lines);
		// A value stored through a pointer and read back soon after stays in a
		// register (see asm_store_carry.ts).
		step("store_carry_lines", store_carry_lines);
		// A scan that compares each element with the one before keeps that
		// one in a register (see asm_previous_element.ts).
		step("previous_element_lines", previous_element_lines);
		step("copy_fold_lines", copy_fold_lines);
		// zero_branch leaves jumps to jumps, which would hide an `if` from
		// the selects below, and what they jumped over.
		step("thread_jumps_lines", thread_jumps_lines);
		step("drop_dead_if_labels_lines", drop_dead_if_labels_lines);
		step("thread_jumps_lines", thread_jumps_lines);
		// A branch around one `add xN, xN, #1` becomes `cinc` (see
		// asm_branch_cinc.ts): a counting `if` no longer mispredicts. After
		// zero_branch, whose cbz/tbz forms it also takes.
		step("branch_cinc_lines", branch_cinc_lines);
		// Its selects join blocks: what a check above them proved now holds
		// below.
		step("value_reuse_lines", value_reuse_lines);
		// Range checks a loop's own bounds decide are tested once, before a
		// copy of the loop without them (see asm_loop_checks.ts).
		step("loop_checks_lines", loop_checks_lines);
		// Loops that add something up over a string's bytes run sixteen at a
		// time (see asm_vectorize_bytes.ts). After branch_cinc, whose selects
		// leave their bodies straight-line.
		step("vectorize_bytes_lines", vectorize_bytes_lines);
		// Loop-carried store forwarding — a load of the element the previous
		// iteration stored reads a register instead (see asm_loop_carry.ts).
		// After branch_cinc, whose selects leave loop bodies straight-line.
		step("loop_carry_lines", loop_carry_lines);
		// Loop-invariant element promotion — an element the loop reads and
		// writes at one fixed address lives in a register for the loop,
		// loaded before it and stored after it (see asm_element_promote.ts).
		step("element_promote_lines", element_promote_lines);
		// Array addresses and constants a loop works out again each time round
		// are computed before it (see asm_loop_address.ts). After the two
		// passes above, which match the unhoisted addresses.
		step("loop_address_lines", loop_address_lines);
		// Integer sums in a tight loop are regrouped: what doesn't change is
		// added up before it, and each value comes from the nearest one held
		// (see asm_linear_sums.ts).
		step("linear_sums_lines", linear_sums_lines);
		// A list a loop pushes to keeps its length, capacity and buffer in
		// registers, with the call left for when it has to grow (see
		// asm_list_push.ts).
		step("list_push_lines", list_push_lines);
		step("narrow_dead_upper_lines", narrow_dead_upper_lines);
		// Vector store-to-load forwarding and dead vector stores on straight
		// lines (see asm_vector_forward.ts): unrolled vector loops keep their
		// state in registers between copies.
		step("vector_forward_lines", vector_forward_lines);
		// The forwarded reloads are copies, read once: read the source
		// instead and drop the copy (see asm_vector_copies.ts).
		step("propagate_vector_copies_lines", propagate_vector_copies_lines);
		// Vector frame slots a loop carries stay in registers across it (see
		// asm_vector_slot_promote.ts); its copies then fold as above.
		step("vector_slot_promote_lines", vector_slot_promote_lines);
		step("propagate_vector_copies_lines", propagate_vector_copies_lines);
		// A float stored through an integer register is stored from its own
		// (see asm_float_slot_store.ts), and the elements whose index is only
		// now a constant load once (see asm_load_cse.ts).
		step("float_slot_store_lines", float_slot_store_lines);
		step("eliminate_duplicate_fpr_loads_lines", eliminate_duplicate_fpr_loads_lines);
		step("forward_fp_reloads_lines", forward_fp_reloads_lines);
		// Copies of one float constant share a register, which leaves more for
		// the passes below (see asm_shared_constants.ts).
		step("shared_constants_lines", shared_constants_lines);
		step("eliminate_dead_fp_values_lines", eliminate_dead_fp_values_lines);
		// Floats in a loop body stay in registers instead of going through
		// frame slots and copies (see asm_fp_values.ts). After the vector
		// passes, which match the shapes it rewrites.
		step("fp_values_early_lines", fp_values_early_lines);
		// Stores to frame slots nothing reads (see asm_unread_stores.ts).
		step("unread_stores_lines", unread_stores_lines);
		// What all the folds above left computed and unread (see
		// asm_late_dce.ts).
		step("late_dce_lines", late_dce_lines);
		// By now a register may be free around a loop's back edge for a vector
		// slot that didn't get one.
		step("vector_slot_promote_lines", vector_slot_promote_lines);
		step("propagate_vector_copies_lines", propagate_vector_copies_lines);
		// Matching float work in a loop body goes two lanes at a time (see
		// asm_fp_pairs.ts). Once the passes above have cleared its copies.
		step("fp_pairs_lines", fp_pairs_lines);
		// The loops it left alone use every register that is free, which can
		// take the last read of a slot.
		step("fp_values_lines", fp_values_lines);
		step("unread_stores_lines", unread_stores_lines);
		// Small structs are copied and cleared in place, not by calls (see
		// asm_inline_copies.ts).
		step("inline_copies_lines", inline_copies_lines);
		// Values parked in callee-saved registers that no call crosses move
		// to scratch ones, saves and all (see asm_save_free_regs.ts).
		step("save_free_regs_lines", save_free_regs_lines);
		step("drop_leaf_frames_lines", drop_leaf_frames_lines);
		// A calling function's local area that the slot passes emptied (no
		// x29- or sp-relative access left) drops its `sub`/`add sp` (see
		// asm_dead_frame.ts).
		step("drop_dead_frames_lines", drop_dead_frames_lines);
		step("elide_unused_saves_lines", elide_unused_saves_lines);
		// Paired saves — two neighbouring callee-saved pushes become one
		// `stp`, their pops one `ldp` (see asm_pair_saves.ts). Last, so
		// every pass above still sees one push per line.
		step("pair_saves_lines", pair_saves_lines);
		step("drop_self_moves_lines", drop_self_moves_lines);
		// Shrink-wrapping — frameless early returns (a recursive function's
		// base cases) run before the prologue and return directly (see
		// asm_shrink_wrap.ts). After the save pairing, once the prologue is
		// final.
		step("shrink_wrap_lines", shrink_wrap_lines);
		// A frame only calls off the usual path need goes around those calls
		// (see asm_call_frame.ts).
		step("call_frame_lines", call_frame_lines);
		step("duplicate_epilogues_lines", duplicate_epilogues_lines);
		// Rare updates of a running minimum or maximum move out of their loop
		// (see asm_cold_blocks.ts). Last: every pass above reads blocks in
		// place.
		step("cold_blocks_lines", cold_blocks_lines);
		step("restore_panics_lines", (lines) => panics.restore(lines));
		asm = end_scratch(asm);
		// After every pass, so the optimizer sees the code of an ordinary build.
		if (status.trace_functions) asm = trace_functions_lines(asm, status.trace_functions);
		if (options.audit) {
			// The main-function audit_check + pool shutdown hook is emitted
			// directly by build_function_node (it knows main's return label).
			//
			// Raw assembly blocks in the library (e.g. int_to_string,
			// StringBuilder_to_string) call _malloc/_realloc/_strdup/_calloc/
			// _free directly. Wrap them so the audit counter stays balanced —
			// an unwrapped allocation whose eventual free IS wrapped would
			// read as a phantom over-free. Mirrors wrap_c_allocators on the C
			// side (nomen_realloc_wrap only counts a null old_ptr, matching
			// realloc's malloc-equivalence).
			//
			// Line-anchored with a word boundary rather than a bare
			// `bl _malloc\n` substring: a call with a trailing comment (the
			// Channel's send path carried `bl _strdup  // x0 = owned copy`)
			// escaped the substring form, so its allocation stayed raw while
			// the paired receive freed through the wrapper — two stale frees
			// per message (the node and its payload), the Channel-handoff
			// audit finding. Wrapped forms (`bl _nomen_malloc_wrap`) never
			// match: `bl _malloc` requires the exact `bl _` prefix.
			asm = split_lines(
				join_lines(asm)
					.replace(/^(\s*)bl (?:_nomen_string)?_malloc\b/gm, "$1bl _nomen_malloc_wrap")
					.replace(/^(\s*)bl _calloc\b/gm, "$1bl _nomen_calloc_wrap")
					.replace(/^(\s*)bl _realloc\b/gm, "$1bl _nomen_realloc_wrap")
					.replace(/^(\s*)bl _strdup\b/gm, "$1bl _nomen_strdup_wrap")
					.replace(/^(\s*)bl _free\b/gm, "$1bl _nomen_free_wrap")
					.replace(HEAP_FREE_CALL_RE, "$1bl _nomen_free_wrap"),
			);
		} else {
			// Every free/realloc skips the shared empty-string buffer
			// (a64_empty_string_runtime, appended at the end of the build;
			// C_EMPTY_STRING_RUNTIME has the why). Same line anchoring as the
			// audit rewrite above, so `.asciz` string data is never touched.
			asm = split_lines(
				join_lines(asm)
					.replace(/^(\s*)bl _free\b/gm, "$1bl _nomen_free")
					.replace(/^(\s*)bl _realloc\b/gm, "$1bl _nomen_realloc")
					// A heap-only free (a Box wrapper: emit_heap_free) needs
					// neither check — it calls free itself.
					.replace(HEAP_FREE_CALL_RE, "$1bl _free"),
			);
		}
		// A `free` that ends its function jumps instead (see asm_tail_calls.ts).
		if (options.optimize) asm = tail_frees_lines(asm);
		// Validate the final assembly (lift it into structured form and check
		// mnemonic shapes, branch targets, flag discipline, stack balance).
		// A backend emission bug fails the build here with the offending line
		// instead of surfacing as an assembler error or silent miscompile.
		// The lift runs ONCE: lift_functions performs the full validate_asm
		// pass internally, and the balance check below consumes the same
		// structured functions (re-lifting per check doubled the cost).
		// Split user TUs branch to system.o symbols (closure thunks tail-call
		// System functions) — external by linkage, so the definedness check
		// applies to single-TU builds only.
		const { result: lifted } = lift_functions_lines(asm, {
			allow_external_branch_targets: status.emit_mode === "user",
		});
		const lift_errors = lifted.errors;
		if (lift_errors.length > 0) {
			if (!status.build_errors) status.build_errors = [];
			for (const e of lift_errors.slice(0, 20)) {
				status.build_errors.push({
					message: `asm: ${e.message} — ${e.text.trim()}`,
					start: 0,
				});
			}
		}
		// Stack-balance validation (the deferred phase-1 check, now per-block):
		// sp must return to its entry value at each `ret`. Joins with unequal
		// path deltas become unknown (never error) — the classic epilogue-diamond
		// pattern stays clean while straight-line imbalance fails loudly.
		const balance_errors = stack_balance_errors_from_lift(lifted);
		if (balance_errors.length > 0) {
			if (!status.build_errors) status.build_errors = [];
			for (const e of balance_errors.slice(0, 20)) {
				status.build_errors.push({
					message: `asm: ${e.message} — ${e.text.trim()}`,
					start: 0,
				});
			}
		}
		a64_lines = asm;
	} else {
		// Scan-detected borrow-returning functions (a class-typed return that
		// hands back a container element) steer BOTH backends' declaration
		// ownership — see build_c/build_declaration_node's
		// val_is_borrowing_call.
		// GUI builds `#import` Apple frameworks (Cocoa/UIKit) which drag in
		// MacTypes.h, whose typedefs (`Size`, `Point`, …) collide with Nomen's
		// own struct/enum typedefs. Detect that situation up front (it depends
		// only on raw `#arch` blocks referencing the objc runtime) and mangle
		// user typedef names with `nm_` for this build, keeping struct tags
		// unchanged. See `set_c_typedef_mangling` / `c_typedef_name`. Mirrors
		// the aarch64 companion's strategy. Off for every non-GUI program.
		set_c_typedef_mangling(build_needs_objc(root, status.platform));
		// Internal linkage for user functions in release builds: the System
		// TU never calls user code, and a GUI build's ObjC companion might,
		// so it keeps external linkage there.
		status.local_functions =
			!!options.optimize &&
			status.emit_mode !== "system" &&
			!build_needs_objc(root, status.platform);
		build_c_node(root, status);
		const members = member_names(status);
		status.code = escape_member_uses(status.code, members);
		status.headers = escape_member_uses(status.headers, members);
		// Split-build runtime definitions: the system TU defines the shared
		// concurrency runtime with external linkage (ensure_concurrency_runtime
		// accumulated it mid-emission, when status.code was mid-function) —
		// flush it at the END of the code so the definitions sit at file
		// scope, after main.h's declarations have been included (the TU's own
		// code references the symbols through those). The user TU carries
		// only the declarations (system.h) and links against this copy. Must
		// run before the audit wrap below so the runtime's raw malloc/free
		// calls are wrapped like the rest.
		if (status.c_runtime_defs) {
			status.code = status.code + "\n" + status.c_runtime_defs;
			status.c_runtime_defs = undefined;
		}
		// A `view T` is a non-mv, non-escaping (ptr, len) slice into a
		// container's buffer. Every view — `view string`, `view int`, `view
		// User`, ... — lowers to the same C struct; the element type lives in
		// the Nomen `Type` (used to cast `ptr` on `.at`), not in the struct.
		// Defined up front so any view reference (notably a slice method's
		// #arch body, emitted whenever System is imported) compiles.
		//
		// `string` is the fat 16-byte { char* ptr; long long len; } value. The
		// buffer is NUL-terminated at ptr[len] (libc/FFI keep working);
		// `.length` is a `.len` field load. nomen_str_dup deep-copies (the
		// copy owns its heap buffer — the input keeps its own); raw #arch
		// bodies see a thin char* via _raw_ adapters (build_raw_node).
		status.code =
			`typedef struct { void* ptr; long long len; } nomen_view;\n` +
			`typedef struct { char* ptr; long long len; } nomen_string;\n` +
			// Literal values live in the shared literal section where the object
			// format has one (C_STATIC_LIT_RUNTIME): an owned copy shares those
			// bytes instead of allocating (nomen_str_dup below), and free,
			// realloc and String.set already treat a section pointer as shared
			// read-only data.
			`#define nomen_str_lit(s, n) NOMEN_LIT_STRING(s, n)\n` +
			// A bare prototype, not <stdlib.h>: a system include here would
			// precede the runtime's _XOPEN_SOURCE define and pin the wrong
			// ucontext_t layout (see the feature-test macro note below).
			`void *malloc(__SIZE_TYPE__);\n` +
			`#include <string.h>\n` +
			// In audit mode wrap_c_allocators rewrites strdup/malloc to the
			// nomen_*_wrap counters — declare them before use (the definitions
			// live in audit_runtime.o, linked separately).
			(options.audit
				? `void *nomen_strdup_wrap(const char *);\nvoid *nomen_realloc_wrap(void *, __SIZE_TYPE__);\n`
				: "") +
			C_EMPTY_STRING_RUNTIME +
			`static nomen_string nomen_str_dup(nomen_string s) {\n` +
			`\tif (!s.ptr) return s;\n` +
			// A shared literal already owns neither allocation nor a free (see
			// C_STATIC_LIT_RUNTIME): keep its bytes and share them.
			`\tif (NOMEN_IS_STATIC_LIT(s.ptr)) return s;\n` +
			// An empty copy shares the never-freed empty buffer (see
			// C_EMPTY_STRING_RUNTIME): no allocation, no free.
			`\tif (s.len == 0) { nomen_string e = { nomen_empty_buf, 0 }; return e; }\n` +
			// Length-based, not strdup: strings are byte arrays and may
			// hold NUL bytes, which strdup would truncate at.
			`\tnomen_string r = { nomen_string_malloc(s.len + 1), s.len };\n` +
			`\tmemcpy(r.ptr, s.ptr, s.len);\n` +
			`\tr.ptr[s.len] = 0;\n` +
			`\treturn r;\n` +
			`}\n` +
			// `s += t`: grow the block `s` owns, where a new one would copy all
			// of it each time. `t` may lie inside `s`.
			`__attribute__((unused)) static nomen_string nomen_str_append(nomen_string s, nomen_string t) {\n` +
			`\tif (t.len == 0) return s;\n` +
			`\tint inside = t.ptr >= s.ptr && t.ptr < s.ptr + s.len;\n` +
			`\tlong long at = inside ? t.ptr - s.ptr : 0;\n` +
			// (A long string grows by doubling, or most appends would move it:
			// asking for the size a block already has costs nothing.)
			`\tunsigned long long size = s.len + t.len + 1;\n` +
			`\tif (size > 65536) size = 1ULL << (64 - __builtin_clzll(size - 1));\n` +
			`\tnomen_string r = { (char*)realloc(s.ptr, size), s.len + t.len };\n` +
			`\tmemcpy(r.ptr + s.len, inside ? r.ptr + at : t.ptr, t.len);\n` +
			`\tr.ptr[r.len] = 0;\n` +
			`\treturn r;\n` +
			`}\n` +
			// A literal returned through a plain `out` (see
			// C_STATIC_LIT_RUNTIME): shared exactly like any other literal
			// value now — or a copy where there is no literal section.
			`#if defined(NOMEN_LIT_SECTION)\n` +
			`#define NOMEN_RET_LIT(s, n) nomen_str_lit(s, n)\n` +
			`#else\n` +
			`#define NOMEN_RET_LIT(s, n) nomen_str_dup(nomen_str_lit(s, n))\n` +
			`#endif\n` +
			status.code;
		// A GUI system TU's file-scope raw blocks (build_raw_node) join its
		// code after `#include "main.h"` — before the allocator routing
		// below, which must reach them like any other code.
		if (status.system_file_scope_code) {
			const at = status.code.indexOf(`#include "main.h"\n`);
			if (at >= 0) {
				const end = at + `#include "main.h"\n`.length;
				status.code =
					status.code.slice(0, end) + status.system_file_scope_code + status.code.slice(end);
			} else {
				status.code = status.system_file_scope_code + status.code;
			}
		}
		// Drop the library functions `main` can't reach before clang sees
		// them (build_c/prune_c_functions.ts): at -O3 it optimizes every
		// external definition. Whole programs only, as on aarch64.
		if (status.emit_mode === "all") {
			const roots =
				(status.file_scope_c ?? "") +
				(status.c_companion_functions ?? []).map((f) => f.raw_code).join("\n");
			const user = user_symbols(root);
			const is_user = (name: string): boolean =>
				user.names.has(name) || user.prefixes.some((p) => name.startsWith(p));
			status.code = prune_unreachable_c_functions(status.code, status.headers, roots, is_user);
		}
		if (options.audit) {
			// Route the C backend through audit_runtime.c (the same runtime
			// aarch64 uses): wrap every malloc/calloc/realloc/free/strdup so
			// the balanced counter in nomen_*_wrap tracks allocations, and
			// declare the wrappers + nomen_audit_check (which main calls at
			// exit — see build_function_node). check_output links
			// audit_runtime.o and fails the test on any "LEAK:" output.
			//
			// Both status.code AND status.headers must be wrapped: the pool
			// infrastructure (emitted by build_spawn_node) lives in headers
			// and uses raw malloc/free. Without wrapping those, the audit
			// counter would be unbalanced (pool frees wouldn't decrement).
			status.code = wrap_c_allocators(status.code);
			// Prepend declarations so they appear before the pool code that
			// uses them, then wrap the rest of the headers.
			status.headers =
				`void *nomen_malloc_wrap(__SIZE_TYPE__);\n` +
				`void *nomen_calloc_wrap(__SIZE_TYPE__, __SIZE_TYPE__);\n` +
				`void *nomen_realloc_wrap(void *, __SIZE_TYPE__);\n` +
				`void nomen_free_wrap(void *);\n` +
				`void *nomen_strdup_wrap(const char *);\n` +
				`void nomen_audit_check(void);\n` +
				(options.trace ? C_TRACE_DECLARATIONS : "") +
				wrap_c_allocators(options.trace ? trace_fiber_switches(status.headers) : status.headers);
		} else {
			// Every free/realloc skips the shared empty-string buffer (see
			// C_EMPTY_STRING_RUNTIME). Under audit the wrappers above do it.
			// The headers (pool runtime) may run before the prelude in
			// status.code, so they carry their own guarded copy.
			status.code = route_c_frees(status.code);
			status.headers = C_EMPTY_STRING_RUNTIME + route_c_frees(status.headers);
		}
		// In user mode the system TU owns the System type definitions and the
		// shared runtime helpers; the user TU references them through this
		// include. (The system TU is compiled to a cached object first, so
		// system.h is on disk before the user TU is compiled.)
		if (status.emit_mode === "user") {
			status.headers = `#include "system.h"\n` + status.headers;
		}
	}

	// aarch64: the precompiled system object holds Coroutine's static wrappers
	// (Coroutine.yield / is_coroutine / set_cooperative), which branch into the
	// runtime. The system object is assembly-only — it cannot define those
	// C symbols itself — so every user companion of a split build must carry
	// the pool + fiber runtime, whether or not this program uses concurrency.
	// A whole program has no system object: the code that uses the runtime
	// pulled it in as it was emitted, and the rest of it (about 1,300 lines
	// of C compiled at -O3 on every build) is dead weight.
	if (options.arch === "aarch64" && status.emit_mode === "user") {
		ensure_concurrency_runtime_a64(status);
		// Same contract for the WeakHandle registry (STRUCT_PLAN_3 N3): the
		// system object's class destroys call __nomen_weak_invalidate.
		ensure_weak_runtime_a64(status);
	}

	let companion: string | undefined;
	// Generate the companion file when there's anything to put in it:
	// either companion-C raw-block functions, or file-scope C (pool
	// infrastructure, race-mode helpers) that the asm references via bl.
	if (
		(status.c_companion_functions && status.c_companion_functions.length > 0) ||
		status.file_scope_c
	) {
		companion = escape_member_uses(
			generate_companion(status.c_companion_functions ?? [], status),
			member_names(status),
		);
	}
	// Mach-O reserves leading-`L` symbols for assembler-local labels, so an
	// L-prefixed companion function (any method of an `LevelIndicator`-shaped
	// struct) can't be referenced across objects: the asm's `bl L…` is
	// rejected and clang drops the L-prefixed `__asm__` binding from the
	// object symbol table. generate_companion already binds those symbols
	// under a `_`-prefixed alias (sanitize_companion_label); rewrite the asm
	// text's references — call sites, thunk branches, data refs — to match.
	// A bare `\b${label}` (no trailing boundary) covers both the plain label
	// and its `_c`-suffixed body in one pass.
	if (
		options.arch === "aarch64" &&
		companion &&
		status.c_companion_functions &&
		is_macho_platform(status.platform)
	) {
		for (const entry of status.c_companion_functions) {
			const label = companion_function_label(entry.func, entry.struct_name, status);
			if (label.startsWith("L") && a64_lines) {
				a64_lines = split_lines(
					join_lines(a64_lines).replace(new RegExp(`\\b${label}`, "g"), `_${label}`),
				);
			}
		}
	}
	// The companion C file contains the pool infrastructure (file_scope_c)
	// which uses raw malloc/free. Wrap them for audit so the counter stays
	// balanced. Must happen after companion generation (the pool code isn't
	// in status.code — it's in file_scope_c → companion).
	if (companion && options.audit) {
		companion = wrap_c_allocators(companion);
		if (options.trace) companion = C_TRACE_DECLARATIONS + trace_fiber_switches(companion);
	} else if (companion) {
		// Its frees may receive the shared empty-string buffer too.
		companion = C_EMPTY_STRING_RUNTIME + route_c_frees(companion);
	}

	if (
		status.headers.includes("struct Point") &&
		!status.headers.includes("typedef struct Point") &&
		process.env.NOMEN_DBG
	) {
		console.error(
			"DBG build.ts: headers has forward Point but no typedef. len=",
			status.headers.length,
		);
	}
	if (a64_lines) {
		if (options.local_labels) {
			a64_lines = localize_labels_lines(a64_lines, options.platform ?? default_platform());
			if (options.optimize) {
				// The dead-label drop keys on the localized `L` names, so the
				// labels inversion and rotation left unreferenced only go
				// here — and with them the unreachable `else` arm and the
				// jump over it to the next line.
				for (let round = 0; round < 2; round++) {
					a64_lines = flat_lines(drop_dead_labels_lines(a64_lines));
					// A dropped label can leave `b.cc L1; b L2; L1:` adjacent
					// (an `||` condition's body label sat between them).
					a64_lines = flat_lines(invert_branch_over_branch_lines(a64_lines));
					a64_lines = flat_lines(thread_jumps_lines(a64_lines));
				}
				a64_lines = flat_lines(drop_dead_labels_lines(a64_lines));
				a64_lines = flat_lines(eliminate_dead_fp_values_lines(a64_lines));
				a64_lines = flat_lines(eliminate_dead_cycle_moves_lines(a64_lines));
				a64_lines = flat_lines(copy_fold_lines(a64_lines));
				a64_lines = flat_lines(drop_self_moves_lines(a64_lines));
				a64_lines = flat_lines(loop_step_copy_lines(a64_lines));
				// Values live across calls to functions of this program that
				// leave scratch registers alone move to those, saves and all
				// (see asm_call_clobbers.ts). Every pass above takes a call to
				// overwrite all of them, so none may run after this one; and
				// only a whole program has every callee's final body.
				if ((options.emit_mode ?? "all") === "all" && !skips_pass("call_clobbers_lines")) {
					a64_lines = flat_lines(call_clobbers_lines(a64_lines));
				}
				// Small loops stay clear of 4 KB boundaries (see
				// asm_page_loops.ts). Last: every pass above reads a
				// `.p2align` as the start of a function.
				a64_lines = page_loops_lines(a64_lines);
			}
		}
		// The empty-string buffer and the free/realloc helpers, after the
		// passes and validators (the helpers branch to libc).
		status.code = join_lines(a64_lines) + a64_empty_string_runtime(status.platform);
	}
	if (options.arch !== "aarch64" && status.emit_mode === "all" && status.weak_runtime_emitted) {
		drop_unneeded_weak_invalidates(status, companion);
	}
	if (status.local_functions_used) {
		// A companion is a second translation unit that may call any of
		// them, so they keep external linkage when there is one.
		status.headers =
			`#ifndef NOMEN_LOCAL\n#define NOMEN_LOCAL${companion ? "" : " static"}\n#endif\n` +
			status.headers;
	}
	if (status.debug) {
		if (options.arch === "aarch64") {
			status.code = add_a64_call_places(status.code, status.debug, root);
			status.code = add_aarch64_debug_info(status.code, status.debug, debug_generated_file, status);
		} else {
			const placed = add_c_call_places(
				finalize_c_lines(status.code, debug_generated_file),
				status.headers,
				root,
			);
			status.code = placed.code;
			status.headers = placed.headers;
		}
	}
	if (options.arch === "aarch64") {
		status.code = join_lines(
			panic_exit_lines(split_lines(status.code), is_elf_platform(status.platform)),
		);
	}
	// Last, so the passes and the debug records above see one dialect.
	if (options.arch === "aarch64" && is_elf_platform(status.platform)) {
		status.code = join_lines(elf_spellings_lines(split_lines(status.code)));
	}
	const skipped_reached = first_skipped_reference(status.skipped_labels, [
		status.code,
		status.headers,
		companion,
	]);
	if (skipped_reached && process.env.NOMEN_SKIP_DEBUG) {
		console.error(`nomen: a skipped library body is reached: ${skipped_reached}`);
	}
	return {
		headers: status.headers,
		code: status.code,
		companion,
		errors: status.build_errors?.map((e) => ({
			...e,
			code: e.code ?? "internal_backend_error",
			line: 0,
			column: 0,
		})),
		weak_runtime_defined: status.weak_runtime_emitted,
		emitted_struct_names: status.emitted_struct_names,
		skipped_reached: !!skipped_reached,
	};
}

/**
 * A class destroy invalidates the WeakHandle slots that hold the object
 * (`__nomen_weak_invalidate`), but a slot only exists once something
 * registers one. In a whole program where nothing does, the registry is
 * never allocated and every invalidate returns at once, so the calls go:
 * one load and branch per destroyed object, and the inlined slot loop that
 * made each destroy a bigger function (binarytrees -3%). A split build
 * keeps them: the other unit may register.
 */
function drop_unneeded_weak_invalidates(status: BuildStatus, companion: string | undefined): void {
	const registers = (text: string | undefined): boolean =>
		!!text && /__nomen_weak_register\((?!void \*obj\))/.test(text);
	if (registers(status.code) || registers(status.headers) || registers(companion)) return;
	status.code = status.code.replaceAll("__nomen_weak_invalidate(self);\n", "");
}

/**
 * The first label of a skipped (dead) library body that the output still
 * names. Such a body was emitted nowhere, so the output would not link —
 * or, through a companion, would call nothing: the caller compiles again
 * without skipping (compile_program.ts). Matching whole identifiers, a `_`
 * prefix (a Mach-O C symbol) included, can only over-report.
 */
function first_skipped_reference(
	labels: string[] | undefined,
	texts: (string | undefined)[],
): string | undefined {
	if (!labels?.length) return undefined;
	const set = new Set(labels);
	for (const text of texts) {
		if (!text) continue;
		// What a string literal says refers to nothing.
		for (const m of text.matchAll(/'\\?"'|"[^"\\\n]*(?:\\.[^"\\\n]*)*"|[A-Za-z_]\w*/g)) {
			const t = m[0];
			if (set.has(t)) return t;
			if (t.charCodeAt(0) === 95 && set.has(t.slice(1))) return t.slice(1);
		}
	}
	return undefined;
}

/**
 * Build both translation units of the System-lib tiering split in one call:
 * the precompilable `system` TU (non-generic System code + System-instantiated
 * generics) and the per-program `user` TU (user code + user-typed generics +
 * the program's literals/vtables). Returns a BuildResult whose `code`/`headers`
 * are the user TU and whose `system_code`/`system_headers` are the system TU.
 * The harness compiles the system TU once (cached by content hash) and links it
 * with every user TU that needs the same System subset — so a codegen change
 * affecting only user emission keeps the cached system object warm. Plain
 * `build()` (single TU, `emit_mode` undefined) is unchanged.
 */
export function build_split(
	root: BaseNode,
	options: {
		arch?: "c" | "aarch64";
		platform?: string;
		audit?: boolean;
		optimize?: boolean;
	} = {},
): BuildResult {
	const platform = options.platform ?? default_platform();
	// GUI (ObjC) builds use file-scope raw C blocks (resize callbacks, etc.)
	// whose emission is hard to partition cleanly across TUs, and they're rare
	// + already slow (Apple-framework linking). Fall back to a single TU so the
	// split stays robust for the ~99% non-GUI case that benefits from caching.
	if (build_needs_objc(root, platform)) {
		return build(root, options);
	}
	const sys = build(root, { ...options, emit_mode: "system" });
	const usr = build(root, {
		...options,
		emit_mode: "user",
		// The registry must be defined exactly once across the linked TUs.
		// Phase R: the System library may hold no classes, so the user TU can
		// no longer assume the system object carries the definition.
		system_defines_weak_runtime: !!sys.weak_runtime_defined,
	});
	// Companions (companion-C raw C / pool infra) may originate on either
	// side; concatenate so the linked binary sees both.
	const companions = [sys.companion, usr.companion].filter(Boolean) as string[];
	return {
		headers: usr.headers,
		code: usr.code,
		system_code: sys.code,
		system_headers: sys.headers,
		companion: companions.length ? companions.join("\n") : undefined,
		errors: [...(usr.errors ?? []), ...(sys.errors ?? [])],
		skipped_reached: !!(sys.skipped_reached || usr.skipped_reached),
	};
}

/**
 * Derive a default target platform from the host when none is supplied.
 * Re-exported from the shared module so the checker's `#if` folding and the
 * build agree on the default target without importing each other. See
 * `src/default_platform.ts`.
 */
export { default as default_platform } from "./default_platform.ts";

/**
 * Whether a top-level definition belongs in the precompilable System
 * translation unit. Re-exported from the shared util so build_block_node
 * (both backends) and build.ts share one implementation without a circular
 * import. See `src/build_c/utils/is_system_definition.ts`.
 */
export { default as is_system_definition } from "./build_c/utils/is_system_definition.ts";

/**
 * Wrap every allocator/deallocator call in generated C so the audit runtime's
 * balanced counter (nomen_malloc_count) tracks them. `\b` word boundaries make
 * this safe to run as a single pass: `nomen_malloc_wrap(` already has a `_`
 * (a word char) before `malloc`, so the regex won't re-match the substituted
 * text, and `calloc(`/`realloc(` don't contain `malloc(`. Used only under
 * audit — without it the C backend emits raw malloc/free (no counting).
 * String/character literals and comments are skipped (C_ALLOCATOR_CALL_RE),
 * so a user string reading "free(x)" keeps its text.
 */
function wrap_c_allocators(code: string): string {
	return code.replace(C_ALLOCATOR_CALL_RE, (match, name: string | undefined) =>
		name ? `nomen_${name === "nomen_string_malloc" ? "malloc" : name}_wrap(` : match,
	);
}

// A C string or character literal, a comment, or an allocator call (the
// literals and comments match first, so their text is left alone).
const C_LITERAL_OR_COMMENT = String.raw`"[^"\\\n]*(?:\\.[^"\\\n]*)*"|'[^'\\\n]*(?:\\.[^'\\\n]*)*'|\/\/[^\n]*|\/\*[\s\S]*?\*\/`;
const C_ALLOCATOR_CALL_RE = new RegExp(
	`${C_LITERAL_OR_COMMENT}|\\b(malloc|nomen_string_malloc|calloc|realloc|free|strdup)\\(`,
	"g",
);

/**
 * Returned string literals (`func name = (out string) { return "rex" }`).
 * A plain `out` result is owned, so the caller frees it; rather than copy
 * the literal on every call, the return emits its bytes into the
 * `__nomen_lit` section and every free skips a pointer inside that section,
 * the way it skips the empty buffer. The linker's section bounds cover the
 * whole program (every object's contribution). The section is read-only:
 * `String.set` copies such a string before writing (NOMEN_IS_STATIC_LIT).
 * Mach-O only for now; elsewhere NOMEN_RET_LIT copies, as before.
 */
export const C_STATIC_LIT_RUNTIME =
	// Mach-O: the linker's section$start/section$end symbols.
	`#if defined(__APPLE__)\n` +
	`extern char nomen_lit_start[] __asm("section$start$__DATA_CONST$__nomen_lit");\n` +
	`extern char nomen_lit_end[] __asm("section$end$__DATA_CONST$__nomen_lit");\n` +
	`#define NOMEN_LIT_SECTION __attribute__((section("__DATA_CONST,__nomen_lit")))\n` +
	// ELF: the linker defines __start_/__stop_ for a section named like a C
	// identifier. Weak, so a program with no shared literal still links (both
	// are then null and the range is empty).
	`#elif defined(__ELF__)\n` +
	`extern const char __start_nomen_lit[] __attribute__((weak, visibility("hidden")));\n` +
	`extern const char __stop_nomen_lit[] __attribute__((weak, visibility("hidden")));\n` +
	`#define nomen_lit_start __start_nomen_lit\n` +
	`#define nomen_lit_end __stop_nomen_lit\n` +
	`#define NOMEN_LIT_SECTION __attribute__((section("nomen_lit")))\n` +
	// COFF: grouped sections merge sorted by suffix, so markers in `$a` and
	// `$z` bracket the literals in `$m` (one copy each, selectany).
	`#elif defined(_WIN32)\n` +
	`__declspec(selectany) const char nomen_lit_start[1] __attribute__((section("nomen_lit$a"))) = {0};\n` +
	`__declspec(selectany) const char nomen_lit_end[1] __attribute__((section("nomen_lit$z"))) = {0};\n` +
	`#define NOMEN_LIT_SECTION __attribute__((section("nomen_lit$m")))\n` +
	`#endif\n` +
	`#if defined(NOMEN_LIT_SECTION)\n` +
	`#define NOMEN_IS_STATIC_LIT(p) ((const char *)(p) >= (const char *)nomen_lit_start && (const char *)(p) < (const char *)nomen_lit_end)\n` +
	`#define NOMEN_LIT_AVAIL(p) ((__SIZE_TYPE__)((const char *)nomen_lit_end - (const char *)(p)))\n` +
	// A string literal value: its bytes live once in the literal section (the
	// pointer is shared; free/realloc/String.set treat it as shared read-only).
	`#define NOMEN_LIT_STRING(s, n) ({ static const char _nomen_ls[] NOMEN_LIT_SECTION = s; ` +
	`(nomen_string){ (char *)_nomen_ls, (long long)(n) }; })\n` +
	`#else\n` +
	`#define NOMEN_IS_STATIC_LIT(p) 0\n` +
	`#define NOMEN_LIT_AVAIL(p) 0UL\n` +
	`#define NOMEN_LIT_STRING(s, n) ((nomen_string){ (s), (long long)(n) })\n` +
	`#endif\n` +
	// String.set's copy-on-write test (a `foreign func` in String.nm).
	`static inline int nomen_is_static_lit(void *p) { return NOMEN_IS_STATIC_LIT(p); }\n`;

/**
 * The type id string bytes are allocated with on macOS 14 and later, in clang's
 * encoding (what it passes for `malloc(n * sizeof(char))`): an array of plain
 * data, no pointers.
 *
 * Without an id, malloc picks one of its heap buckets by the calling address.
 * A program that makes and drops one string at a time can land in a bucket
 * with little else in it, where a chunk keeps running empty and full again:
 * the same code ran up to 10% slower or faster depending on where the linker
 * put it. One id for all string bytes keeps them together, and apart from
 * objects that hold pointers. Other allocations keep plain malloc, whose
 * buckets keep different kinds of object apart.
 */
const STRING_BYTES_TYPE_ID = "0x0100004077774924";

/** `_nomen_string_malloc`'s jump: typed where a macOS build's own system has
 *  the typed entry point (macOS 14 is Darwin 23). */
function a64_string_malloc(platform: string | undefined): string {
	const typed =
		is_macho_platform(platform) && process.platform === "darwin" && darwin_version() >= 23;
	if (!typed) return "b _malloc\n";
	const id = BigInt(STRING_BYTES_TYPE_ID);
	const parts = [0n, 16n, 32n, 48n].map(
		(at) => `mov${at ? "k" : "z"} x1, #${(id >> at) & 0xffffn}${at ? `, lsl #${at}` : ""}\n`,
	);
	return `${parts.join("")}b _malloc_type_malloc\n`;
}

/**
 * The shared empty-string buffer. An owned empty string (`nomen_str_dup` of a
 * length-0 string) points here instead of at a fresh 1-byte allocation: `""`
 * can't be `{ NULL, 0 }`, because a null pointer is the in-band null of
 * `string?`, so it needs a real pointer — one that is never freed. Every
 * object defines the buffer weak and hidden, so the linker keeps one copy
 * for the whole program (C TUs, the aarch64 asm objects and companions
 * alike), and every free/realloc goes through `nomen_free`/`nomen_realloc`
 * (route_c_frees, and the asm rewrite in build), which skip or replace it.
 * The audit runtime's wrappers make the same check.
 */
export const C_EMPTY_STRING_RUNTIME =
	`#ifndef NOMEN_EMPTY_STR\n#define NOMEN_EMPTY_STR\n` +
	`#if defined(_WIN32)\n__declspec(selectany) char nomen_empty_buf[1] = {0};\n` +
	`#else\n__attribute__((weak, visibility("hidden"))) char nomen_empty_buf[1] = {0};\n#endif\n` +
	C_STATIC_LIT_RUNTIME +
	// Parenthesized declarators: route_c_frees must not rewrite these
	// (or the helpers' own calls) into the helpers themselves.
	`void (free)(void *);\n` +
	`void *(realloc)(void *, __SIZE_TYPE__);\n` +
	`void *(malloc)(__SIZE_TYPE__);\n` +
	`void *(memcpy)(void *, const void *, __SIZE_TYPE__);\n` +
	// See STRING_BYTES_TYPE_ID. Parenthesized for wrap_c_allocators too.
	`#if defined(__LP64__) && defined(__ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__) && __ENVIRONMENT_MAC_OS_X_VERSION_MIN_REQUIRED__ >= 140000\n` +
	`void *malloc_type_malloc(__SIZE_TYPE__, unsigned long long) __attribute__((malloc, alloc_size(1)));\n` +
	`#define NOMEN_STRING_MALLOC(n) malloc_type_malloc((n), ${STRING_BYTES_TYPE_ID}ULL)\n` +
	`#else\n` +
	`#define NOMEN_STRING_MALLOC(n) (malloc)(n)\n` +
	`#endif\n` +
	`__attribute__((malloc, alloc_size(1), unused)) static inline void *(nomen_string_malloc)(__SIZE_TYPE__ n) {\n` +
	`\treturn NOMEN_STRING_MALLOC(n);\n}\n` +
	`static inline void nomen_free(void *p) {\n` +
	`\tif (p != (void *)nomen_empty_buf && !NOMEN_IS_STATIC_LIT(p)) (free)(p);\n}\n` +
	// A returned literal grows into a fresh buffer: copy what the section
	// holds from it (at most n bytes; never past the section's end). The
	// copy stays out of line: nomen_realloc is inlined at every grow site,
	// and a malloc + memcpy at each one cost clang about 40% more time on
	// a BigInt-sized program for a path that runs once per literal.
	`__attribute__((noinline, cold, unused)) static void *nomen_realloc_lit(void *p, __SIZE_TYPE__ n) {\n` +
	`\t__SIZE_TYPE__ avail = NOMEN_LIT_AVAIL(p);\n` +
	`\tvoid *q = (malloc)(n);\n` +
	`\tif (q) (memcpy)(q, p, n < avail ? n : avail);\n` +
	`\treturn q;\n}\n` +
	`static inline void *nomen_realloc(void *p, __SIZE_TYPE__ n) {\n` +
	`\tif (p == (void *)nomen_empty_buf) return (malloc)(n);\n` +
	`\tif (NOMEN_IS_STATIC_LIT(p)) return nomen_realloc_lit(p, n);\n` +
	`\treturn (realloc)(p, n);\n}\n` +
	`#endif\n`;

/** A heap-only free call (emit_heap_free's placeholder symbol). */
const HEAP_FREE_CALL_RE = new RegExp(`^(\\s*)bl ${HEAP_FREE_SYMBOL}\\b`, "gm");

/** The aarch64 (Mach-O) twin of C_EMPTY_STRING_RUNTIME: the shared buffer
 *  and the `_nomen_free` / `_nomen_realloc` helpers every `bl _free` /
 *  `bl _realloc` is rewritten to, all weak and hidden so each object's copy
 *  coalesces with the others (and with the C TUs' buffer). */
const a64_empty_string_runtime = (platform: string | undefined): string =>
	`\n.section __DATA,__data\n` +
	`.private_extern _nomen_empty_buf\n.weak_definition _nomen_empty_buf\n` +
	`_nomen_empty_buf:\n.byte 0\n` +
	`.text\n.p2align 2\n` +
	`.private_extern _nomen_free\n.weak_definition _nomen_free\n` +
	`_nomen_free:\n` +
	`adrp x16, _nomen_empty_buf@PAGE\nadd x16, x16, _nomen_empty_buf@PAGEOFF\n` +
	`cmp x0, x16\nb.eq 1f\n` +
	// A returned literal (C_STATIC_LIT_RUNTIME): inside the section, skip.
	`adrp x16, ${A64_LIT_START}@PAGE\nadd x16, x16, ${A64_LIT_START}@PAGEOFF\n` +
	`cmp x0, x16\nb.lo 2f\n` +
	`adrp x16, ${A64_LIT_END}@PAGE\nadd x16, x16, ${A64_LIT_END}@PAGEOFF\n` +
	`cmp x0, x16\nb.lo 1f\n` +
	`2:\nb _free\n1:\nret\n` +
	`.p2align 2\n` +
	`.private_extern _nomen_string_malloc\n.weak_definition _nomen_string_malloc\n` +
	`_nomen_string_malloc:\n` +
	a64_string_malloc(platform) +
	`.p2align 2\n` +
	`.private_extern _nomen_realloc\n.weak_definition _nomen_realloc\n` +
	`_nomen_realloc:\n` +
	`adrp x16, _nomen_empty_buf@PAGE\nadd x16, x16, _nomen_empty_buf@PAGEOFF\n` +
	`cmp x0, x16\nb.eq 1f\n` +
	`adrp x16, ${A64_LIT_START}@PAGE\nadd x16, x16, ${A64_LIT_START}@PAGEOFF\n` +
	`cmp x0, x16\nb.lo 2f\n` +
	`adrp x16, ${A64_LIT_END}@PAGE\nadd x16, x16, ${A64_LIT_END}@PAGEOFF\n` +
	`cmp x0, x16\nb.lo 3f\n` +
	`2:\nb _realloc\n` +
	`1:\nmov x0, x1\nb _malloc\n` +
	// A returned literal grows into a fresh buffer holding its bytes (at
	// most n, never past the section's end): x0 = old, x1 = n.
	`3:\nstp x29, x30, [sp, #-32]!\nmov x29, sp\n` +
	`sub x16, x16, x0\ncmp x1, x16\ncsel x16, x1, x16, lo\n` +
	`stp x0, x16, [sp, #16]\n` +
	`mov x0, x1\nbl _malloc\n` +
	`cbz x0, 4f\n` +
	`ldp x1, x2, [sp, #16]\nbl _memcpy\n` +
	`4:\nldp x29, x30, [sp], #32\nret\n` +
	// String.set's copy-on-write test (a `foreign func` in String.nm):
	// whether x0 points into the returned-literal section.
	`.p2align 2\n` +
	`.private_extern _nomen_is_static_lit\n.weak_definition _nomen_is_static_lit\n` +
	`_nomen_is_static_lit:\n` +
	`adrp x16, ${A64_LIT_START}@PAGE\nadd x16, x16, ${A64_LIT_START}@PAGEOFF\n` +
	`cmp x0, x16\nb.lo 1f\n` +
	`adrp x16, ${A64_LIT_END}@PAGE\nadd x16, x16, ${A64_LIT_END}@PAGEOFF\n` +
	`cmp x0, x16\ncset x0, lo\nret\n` +
	`1:\nmov x0, #0\nret\n`;

// A C string or character literal, a comment, or a free/realloc call. The
// literals and comments are matched so their text is skipped: a user string
// that reads "free(x)" must stay as written.
const C_FREE_CALL_RE = new RegExp(`${C_LITERAL_OR_COMMENT}|\\b(free|realloc)\\(`, "g");

/** Route every `free(` / `realloc(` call in C source through
 *  `nomen_free` / `nomen_realloc` (C_EMPTY_STRING_RUNTIME), leaving string
 *  and character literals and comments untouched. */
export function route_c_frees(code: string): string {
	return code.replace(C_FREE_CALL_RE, (match, name: string | undefined) =>
		name ? `nomen_${name}(` : match,
	);
}

/**
 * Whether the C backend's single translation unit will end up `#import`ing
 * Apple's ObjC frameworks (Foundation/Cocoa/UIKit), matching the
 * `needs_objc` gate in build_c/build_root_node.ts. That gate keys off objc
 * runtime symbols (`objc_msgSend`/`objc_getClass`/`sel_registerName`) in the
 * emitted code — and those symbols only ever originate from raw `#arch: c`
 * blocks (the codegen never synthesises objc calls), so scanning the AST's
 * raw nodes before building is equivalent. Used to decide whether to mangle
 * user typedef names (see set_c_typedef_mangling) so they don't collide with
 * MacTypes.h.
 */
/**
 * Whether the program links any GUI library declaration. The precompiled
 * System object leaves out everything under System::Controls (its ObjC
 * half can't be built without Cocoa), so a program that links only the
 * plain-data half — `LayoutLength`, `Size`, `Frame` — must still build as
 * one TU: the split would leave those types defined in neither object.
 */
function links_gui_library(root: BaseNode): boolean {
	const statements = (root as { statements?: BaseNode[] }).statements ?? [];
	return statements.some((n) => n.namespace?.startsWith("System::Controls") ?? false);
}

/**
 * Whether the program must build as a single TU rather than against the
 * precompiled System object: it uses the ObjC runtime, or it links any GUI
 * library declaration at all (see links_gui_library).
 */
export function build_needs_objc(root: BaseNode, platform: string): boolean {
	if (links_gui_library(root)) return true;
	if (platform !== "macos" && platform !== "ios") return false;
	return ast_uses_objc(root);
}

const OBJC_RE = /\bobjc_msgSend\b|\bobjc_getClass\b|\bsel_registerName\b/;

function ast_uses_objc(node: BaseNode | undefined | null): boolean {
	if (!node) return false;
	if (node.node_type === "raw" && OBJC_RE.test((node as RawNode).value)) {
		return true;
	}
	for (const child of child_nodes(node)) {
		if (ast_uses_objc(child)) return true;
	}
	return false;
}
