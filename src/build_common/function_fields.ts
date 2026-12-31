import type BuildStatus from "../build_c/BuildStatus.ts";

/**
 * What the status knows about the function being built. Nothing in it is of use to the next top-level
 * declaration, so it is put back in between, and what it held can go.
 */
export interface FunctionFields {
	access_pins: BuildStatus["access_pins"];
	array_ptr_cache: BuildStatus["array_ptr_cache"];
	buffer_data_cache: BuildStatus["buffer_data_cache"];
	callee_saved_regs_used: BuildStatus["callee_saved_regs_used"];
	closure_env_offsets: BuildStatus["closure_env_offsets"];
	exit_reclaims: BuildStatus["exit_reclaims"];
	loop_writebacks: BuildStatus["loop_writebacks"];
	vn_param_inits: BuildStatus["vn_param_inits"];
	emitted_allocations: BuildStatus["emitted_allocations"];
	force_heap_strings: BuildStatus["force_heap_strings"];
	forwarded_param_inits: BuildStatus["forwarded_param_inits"];
	function_array_params: BuildStatus["function_array_params"];
	function_local_types: BuildStatus["function_local_types"];
	function_param_regs: BuildStatus["function_param_regs"];
	function_param_types: BuildStatus["function_param_types"];
	function_param_vars: BuildStatus["function_param_vars"];
	function_ref_params: BuildStatus["function_ref_params"];
	function_struct_param_slots: BuildStatus["function_struct_param_slots"];
	function_variadic_params: BuildStatus["function_variadic_params"];
	function_view_params: BuildStatus["function_view_params"];
	heap_array_vars: BuildStatus["heap_array_vars"];
	heap_class_arrays: BuildStatus["heap_class_arrays"];
	heap_cleanup_stack: BuildStatus["heap_cleanup_stack"];
	heap_nested_array_types: BuildStatus["heap_nested_array_types"];
	heap_owned_string_arrays: BuildStatus["heap_owned_string_arrays"];
	heap_string_arrays: BuildStatus["heap_string_arrays"];
	heap_string_fields: BuildStatus["heap_string_fields"];
	heap_string_tuple_fields: BuildStatus["heap_string_tuple_fields"];
	heap_strings: BuildStatus["heap_strings"];
	heap_struct_arrays: BuildStatus["heap_struct_arrays"];
	local_data_labels: BuildStatus["local_data_labels"];
	moved: BuildStatus["moved"];
	moved_class_params: BuildStatus["moved_class_params"];
	mv_owns_flag: BuildStatus["mv_owns_flag"];
	nir_alloc_shared: BuildStatus["nir_alloc_shared"];
	nir_caller_saved_claimed: BuildStatus["nir_caller_saved_claimed"];
	nir_emit_ctx: BuildStatus["nir_emit_ctx"];
	nir_loop_carry_regs: BuildStatus["nir_loop_carry_regs"];
	nir_region_free: BuildStatus["nir_region_free"];
	nir_site_allocs: BuildStatus["nir_site_allocs"];
	outer_scope_declarations: BuildStatus["outer_scope_declarations"];
	owned_array_params: BuildStatus["owned_array_params"];
	ownership_frames: BuildStatus["ownership_frames"];
	partial_param_moves: BuildStatus["partial_param_moves"];
	raw_param_reloads: BuildStatus["raw_param_reloads"];
	reassigned_vars: BuildStatus["reassigned_vars"];
	ref_class_slots: BuildStatus["ref_class_slots"];
	ref_slot_vars: BuildStatus["ref_slot_vars"];
	ref_trait_param_traits: BuildStatus["ref_trait_param_traits"];
	ref_trait_slots: BuildStatus["ref_trait_slots"];
	region_preseed: BuildStatus["region_preseed"];
	register_allocations: BuildStatus["register_allocations"];
	scoped_declarations: BuildStatus["scoped_declarations"];
	stack_buffer_arrays: BuildStatus["stack_buffer_arrays"];
	stack_offsets: BuildStatus["stack_offsets"];
	string_literal_labels: BuildStatus["string_literal_labels"];
	string_owns_flags: BuildStatus["string_owns_flags"];
	trait_class_frames: BuildStatus["trait_class_frames"];
	tuple_pending_field_strdups: BuildStatus["tuple_pending_field_strdups"];
	variable_types: BuildStatus["variable_types"];
	vector_scratch_loops: BuildStatus["vector_scratch_loops"];
}

export function function_fields(status: BuildStatus): FunctionFields {
	return {
		access_pins: status.access_pins,
		array_ptr_cache: status.array_ptr_cache,
		buffer_data_cache: status.buffer_data_cache,
		callee_saved_regs_used: status.callee_saved_regs_used,
		closure_env_offsets: status.closure_env_offsets,
		exit_reclaims: status.exit_reclaims,
		loop_writebacks: status.loop_writebacks,
		vn_param_inits: status.vn_param_inits,
		emitted_allocations: status.emitted_allocations,
		force_heap_strings: status.force_heap_strings,
		forwarded_param_inits: status.forwarded_param_inits,
		function_array_params: status.function_array_params,
		function_local_types: status.function_local_types,
		function_param_regs: status.function_param_regs,
		function_param_types: status.function_param_types,
		function_param_vars: status.function_param_vars,
		function_ref_params: status.function_ref_params,
		function_struct_param_slots: status.function_struct_param_slots,
		function_variadic_params: status.function_variadic_params,
		function_view_params: status.function_view_params,
		heap_array_vars: status.heap_array_vars,
		heap_class_arrays: status.heap_class_arrays,
		heap_cleanup_stack: status.heap_cleanup_stack,
		heap_nested_array_types: status.heap_nested_array_types,
		heap_owned_string_arrays: status.heap_owned_string_arrays,
		heap_string_arrays: status.heap_string_arrays,
		heap_string_fields: status.heap_string_fields,
		heap_string_tuple_fields: status.heap_string_tuple_fields,
		heap_strings: status.heap_strings,
		heap_struct_arrays: status.heap_struct_arrays,
		local_data_labels: status.local_data_labels,
		moved: status.moved,
		moved_class_params: status.moved_class_params,
		mv_owns_flag: status.mv_owns_flag,
		nir_alloc_shared: status.nir_alloc_shared,
		nir_caller_saved_claimed: status.nir_caller_saved_claimed,
		nir_emit_ctx: status.nir_emit_ctx,
		nir_loop_carry_regs: status.nir_loop_carry_regs,
		nir_region_free: status.nir_region_free,
		nir_site_allocs: status.nir_site_allocs,
		outer_scope_declarations: status.outer_scope_declarations,
		owned_array_params: status.owned_array_params,
		ownership_frames: status.ownership_frames,
		partial_param_moves: status.partial_param_moves,
		raw_param_reloads: status.raw_param_reloads,
		reassigned_vars: status.reassigned_vars,
		ref_class_slots: status.ref_class_slots,
		ref_slot_vars: status.ref_slot_vars,
		ref_trait_param_traits: status.ref_trait_param_traits,
		ref_trait_slots: status.ref_trait_slots,
		region_preseed: status.region_preseed,
		register_allocations: status.register_allocations,
		scoped_declarations: status.scoped_declarations,
		stack_buffer_arrays: status.stack_buffer_arrays,
		stack_offsets: status.stack_offsets,
		string_literal_labels: status.string_literal_labels,
		string_owns_flags: status.string_owns_flags,
		trait_class_frames: status.trait_class_frames,
		tuple_pending_field_strdups: status.tuple_pending_field_strdups,
		variable_types: status.variable_types,
		vector_scratch_loops: status.vector_scratch_loops,
	};
}

export function put_back_function_fields(status: BuildStatus, fields: FunctionFields): void {
	status.access_pins = fields.access_pins;
	status.array_ptr_cache = fields.array_ptr_cache;
	status.buffer_data_cache = fields.buffer_data_cache;
	status.callee_saved_regs_used = fields.callee_saved_regs_used;
	status.closure_env_offsets = fields.closure_env_offsets;
	status.exit_reclaims = fields.exit_reclaims;
	status.loop_writebacks = fields.loop_writebacks;
	status.vn_param_inits = fields.vn_param_inits;
	status.emitted_allocations = fields.emitted_allocations;
	status.force_heap_strings = fields.force_heap_strings;
	status.forwarded_param_inits = fields.forwarded_param_inits;
	status.function_array_params = fields.function_array_params;
	status.function_local_types = fields.function_local_types;
	status.function_param_regs = fields.function_param_regs;
	status.function_param_types = fields.function_param_types;
	status.function_param_vars = fields.function_param_vars;
	status.function_ref_params = fields.function_ref_params;
	status.function_struct_param_slots = fields.function_struct_param_slots;
	status.function_variadic_params = fields.function_variadic_params;
	status.function_view_params = fields.function_view_params;
	status.heap_array_vars = fields.heap_array_vars;
	status.heap_class_arrays = fields.heap_class_arrays;
	status.heap_cleanup_stack = fields.heap_cleanup_stack;
	status.heap_nested_array_types = fields.heap_nested_array_types;
	status.heap_owned_string_arrays = fields.heap_owned_string_arrays;
	status.heap_string_arrays = fields.heap_string_arrays;
	status.heap_string_fields = fields.heap_string_fields;
	status.heap_string_tuple_fields = fields.heap_string_tuple_fields;
	status.heap_strings = fields.heap_strings;
	status.heap_struct_arrays = fields.heap_struct_arrays;
	status.local_data_labels = fields.local_data_labels;
	status.moved = fields.moved;
	status.moved_class_params = fields.moved_class_params;
	status.mv_owns_flag = fields.mv_owns_flag;
	status.nir_alloc_shared = fields.nir_alloc_shared;
	status.nir_caller_saved_claimed = fields.nir_caller_saved_claimed;
	status.nir_emit_ctx = fields.nir_emit_ctx;
	status.nir_loop_carry_regs = fields.nir_loop_carry_regs;
	status.nir_region_free = fields.nir_region_free;
	status.nir_site_allocs = fields.nir_site_allocs;
	status.outer_scope_declarations = fields.outer_scope_declarations;
	status.owned_array_params = fields.owned_array_params;
	status.ownership_frames = fields.ownership_frames;
	status.partial_param_moves = fields.partial_param_moves;
	status.raw_param_reloads = fields.raw_param_reloads;
	status.reassigned_vars = fields.reassigned_vars;
	status.ref_class_slots = fields.ref_class_slots;
	status.ref_slot_vars = fields.ref_slot_vars;
	status.ref_trait_param_traits = fields.ref_trait_param_traits;
	status.ref_trait_slots = fields.ref_trait_slots;
	status.region_preseed = fields.region_preseed;
	status.register_allocations = fields.register_allocations;
	status.scoped_declarations = fields.scoped_declarations;
	status.stack_buffer_arrays = fields.stack_buffer_arrays;
	status.stack_offsets = fields.stack_offsets;
	status.string_literal_labels = fields.string_literal_labels;
	status.string_owns_flags = fields.string_owns_flags;
	status.trait_class_frames = fields.trait_class_frames;
	status.tuple_pending_field_strdups = fields.tuple_pending_field_strdups;
	status.variable_types = fields.variable_types;
	status.vector_scratch_loops = fields.vector_scratch_loops;
}
