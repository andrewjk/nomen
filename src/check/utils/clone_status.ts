import type CheckStatus from "../CheckStatus.ts";

/**
 * Clones a status for passing down to checking in a block and discarding afterwards
 */
export default function clone_status(status: CheckStatus): CheckStatus {
	return {
		stack: status.stack,
		scope_depth: status.scope_depth,
		// Locks held by enclosing `with` blocks: a nested `with` inside an `if`
		// or loop body must still see them (check_function_node resets this
		// for a lambda's body, which runs later).
		with_targets: status.with_targets?.slice(),
		types: status.types,
		expected_type: status.expected_type,
		// Clone values, so that we can check whether is_set is set in all branches.
		// Deep-copy the flow-sensitive bound arrays too — otherwise an
		// `apply_bounds`/`apply_negated_bounds` call on a cloned branch (an if
		// body, a while body) mutates the arrays the parent still holds, leaking
		// branch-local facts outwards (e.g. a guard-clause's negation pollutes the
		// parent and suppresses a later guard). The reconciliation in
		// check_if_else_node/check_while_loop_node is responsible for propagating
		// the surviving bounds back to the parent explicitly.
		values: status.values.map((v) => ({
			...v,
			upper_bound_exprs: v.upper_bound_exprs?.slice(),
			lower_bound_exprs: v.lower_bound_exprs?.slice(),
			upper_bound_inclusive_exprs: v.upper_bound_inclusive_exprs?.slice(),
			lower_bound_inclusive_exprs: v.lower_bound_inclusive_exprs?.slice(),
			nonzero_exprs: v.nonzero_exprs?.slice(),
			path_bounds: v.path_bounds
				? new Map(
						[...v.path_bounds].map(([k, b]) => [
							k,
							{
								upper: b.upper?.slice(),
								lower: b.lower?.slice(),
								upper_inclusive: b.upper_inclusive?.slice(),
								lower_inclusive: b.lower_inclusive?.slice(),
								range_lower: b.range_lower,
								range_upper: b.range_upper,
							},
						]),
					)
				: undefined,
		})),
		// Scoped checker allowances: a region sets these around checking a
		// subexpression (a null literal allowed by the expected type, an
		// assignment target exempt from the borrow checks). A cloned region
		// nested inside one — an if-expression arm under a declaration's
		// null allowance — must keep them, or it re-reports errors the
		// enclosing region already allowed. Every setter saves/restores the
		// flag around its region, so plain inheritance is the contract.
		allow_null_value: status.allow_null_value,
		is_assignment_target: status.is_assignment_target,
		// Devirtualization rebind scan: shared by reference — the scan is
		// immutable once a function entry computes it, so block clones (if /
		// while / match bodies) must see the same set. check_function_node
		// assigns a fresh scan for each nested function.
		static_array_candidates: status.static_array_candidates,
		static_array_borrows: status.static_array_borrows,
		devirt_rebound_names: status.devirt_rebound_names, // Current-function context: block clones (if/else/while) stay in the
		// same function, so they keep it; check_function_node overwrites it
		// for a freshly-entered function. The declared-effect verification
		// resolves the current `ref` parameters through it.
		current_function: status.current_function,
		// Undeclared field-effect records: shared by reference so a write
		// inside a branch body reaches the warning pass.
		ref_param_writes: status.ref_param_writes,
		mutated_names: status.mutated_names,
		// Inherited from the current function: block clones (if/else/while)
		// stay in the same function, so they keep the enclosing base. Only
		// `check_function_node` resets it for a freshly-entered function.
		function_value_base: status.function_value_base,
		outer_closures: status.outer_closures,
		loop_value_base: status.loop_value_base,
		function_body_depth: status.function_body_depth,
		// Clone struct, trait and function arrays so that they can be reset when exiting a block
		structs: status.structs.slice(),
		traits: status.traits.slice(),
		enums: status.enums.slice(),
		bitsets: status.bitsets.slice(),
		functions: status.functions.slice(),
		// Unwound declarations get added to until flushed
		allocations: status.allocations,
		var_name_counter: status.var_name_counter,
		type_params: status.type_params,
		errors: status.errors,
		// Share the warnings array like errors: a lint recorded inside a
		// cloned (block/function) scope must survive the clone's discard and
		// reach the root's warning pass.
		warnings: status.warnings,
		// Capture-error dedupe: shared by reference like errors/warnings —
		// a capture error reported inside one clone must suppress the
		// repeat report in a sibling clone.
		reported_capture_errors: status.reported_capture_errors,
		// Parallel-length equations: block clones stay in the same function,
		// so carry a copy (blocks never write; the copy is only for reads).
		// check_function_node resets this for a freshly-entered function.
		equal_lengths: status.equal_lengths?.slice(),
		// Mutating-call tracking: share the same set so records in cloned
		// (block/function) scopes propagate to the root warning pass.
		mutated_local_names: status.mutated_local_names,
		// Unsafe context: block clones (if/else/while bodies) stay inside the
		// same unsafe function, so inherit the flag.
		in_unsafe: status.in_unsafe,
		// View-field invalidations: share the same map/set so an invalidation
		// inside a branch (which may fall through) stays visible afterwards —
		// a conservative union, mirroring mutated_local_names.
		invalidated_view_structs: status.invalidated_view_structs,
		invalidated_view_fields: status.invalidated_view_fields,
		// Hoisted element-borrow receiver temps: shared by reference so a
		// mutation inside a branch or nested lambda body reverts the alias
		// the enclosing statement hoisted (see CheckStatus).
		hoisted_element_borrows: status.hoisted_element_borrows,
		hoisted_element_copies: status.hoisted_element_copies,
		// May-be-null paths: deep-copy so a branch's `== null` narrowing (or a
		// null assignment) doesn't leak into the parent (or a sibling branch).
		// check_if_else_node reconciles the survivors explicitly.
		null_paths: status.null_paths ? new Set(status.null_paths) : undefined,
		// Moved-variable facts: deep-copy — a branch body's move must not
		// leak into the parent or a sibling branch, and a branch-local
		// re-assignment (which un-moves) must not un-move in the parent.
		// Parent facts stay VISIBLE inside the clone: using a variable moved
		// before the branch is an error inside it too.
		moved_variables: status.moved_variables ? new Set(status.moved_variables) : undefined,
		loop_exit_moves: status.loop_exit_moves,
		// A trial's `continue` records its state wherever it sits in the body;
		// a nested loop replaces the list with its own.
		loop_trial_depth: status.loop_trial_depth,
		loop_continues: status.loop_continues,
		loop_borrows: status.loop_borrows,
		// Deferred return-bounds: deep-copy — an entry recorded inside a
		// branch is consumed by the declaration in that same branch; an
		// unconsumed entry dies with the clone instead of feeding a later,
		// unrelated declaration in the parent.
		pending_return_bounds: status.pending_return_bounds
			? new Map([...status.pending_return_bounds].map(([k, v]) => [k, v.slice()]))
			: undefined,
		// Nested-function label uniquification must see every emission name
		// in the program — share the same set across all clones.
		function_emission_names: status.function_emission_names,
		// Nested-type label uniquification: same discipline as functions.
		type_name_counts: status.type_name_counts,
		root_type_namespaces: status.root_type_namespaces,
		type_emission_names: status.type_emission_names,
		// Trusted-internal opt-in: a build-wide flag, inherited by every clone.
		allow_internal: status.allow_internal,
		library_boundary: status.library_boundary,
		// Namespace scoping (docs/SCOPING.md): the file table and per-file
		// import grants are read-only program-wide facts — shared by
		// reference — and gate-error dedupe is program-wide too.
		file_namespaces: status.file_namespaces,
		namespace_imports: status.namespace_imports,
		package_roots: status.package_roots,
		reported_scope_errors: status.reported_scope_errors,
		// Memory-model context flags: a cloned function/block body must keep
		// the same flow context (mono re-check / variadic-arg seeding) and
		// the shared destructure-temp provenance set.
		is_mono_body_recheck: status.is_mono_body_recheck,
		is_library_instance: status.is_library_instance,
		// COMPTIME.md stage 4: `type` parameter bindings of the
		// specialization being re-checked, shared by reference — a call in
		// any nested block must still forward a bound parameter to another
		// generic's `type` parameter.
		comptime_type_bindings: status.comptime_type_bindings,
		arch: status.arch,
		platform: status.platform,
		checking_variadic_arg: status.checking_variadic_arg,
		tuple_dst_from_array: status.tuple_dst_from_array,
		// Nursery context: block clones (if/else/while inside `async { }`)
		// stay inside the same nursery, so both the depth and the stack of
		// body scope depths carry into every clone (spawn_region.ts reads
		// them at spawn constructions nested in branch/loop bodies). The
		// frozen-root sets are shared BY REFERENCE (only the array is
		// copied): a freeze made inside a branch lasts until the block
		// exits, and the frame dies with this clone's discard.
		nursery_depth: status.nursery_depth,
		nursery_scope_depths: status.nursery_scope_depths?.slice(),
		nursery_frozen_roots: status.nursery_frozen_roots?.slice(),
		iterated_containers: status.iterated_containers?.slice(),
	};
}
