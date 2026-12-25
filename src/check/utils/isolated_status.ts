import type CheckStatus from "../CheckStatus.ts";
import clone_status from "./clone_status.ts";

/**
 * A copy of `status` for checking a cloned node on trial: its errors, warnings,
 * hoisted temps and flow facts stay in the copy. What a check declares
 * program-wide (a generic's instance) is shared, and stays.
 */
export default function isolated_status(status: CheckStatus): CheckStatus {
	const copy = clone_status(status);
	const set = <T>(s: Set<T> | undefined) => s && new Set(s);
	copy.stack = status.stack.slice();
	copy.errors = [];
	copy.warnings = [];
	copy.allocations = [];
	copy.loop_borrows = undefined;
	copy.var_name_counter = { ...status.var_name_counter };
	copy.reported_capture_errors = set(status.reported_capture_errors);
	copy.reported_scope_errors = set(status.reported_scope_errors);
	copy.mutated_local_names = set(status.mutated_local_names);
	copy.invalidated_view_structs = set(status.invalidated_view_structs);
	copy.invalidated_view_fields =
		status.invalidated_view_fields &&
		new Map([...status.invalidated_view_fields].map(([k, v]) => [k, new Set(v)]));
	copy.hoisted_element_borrows =
		status.hoisted_element_borrows && new Map(status.hoisted_element_borrows);
	copy.hoisted_element_copies =
		status.hoisted_element_copies && new Map(status.hoisted_element_copies);
	return copy;
}
