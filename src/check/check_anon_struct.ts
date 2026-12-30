import add_error from "../add_error.ts";
import { structs_named } from "../build_common/structs_named.ts";
import AnonStructNode from "../nodes/AnonStructNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import { set_resolved_function } from "../nodes/set_resolved_function.ts";
import Type from "../nodes/Type.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import { get_or_create_anon_struct } from "./utils/anon_struct.ts";
import copy_borrowed_coalesce from "./utils/copy_borrowed_coalesce.ts";
import { keep_base_first, keep_values_first, save_calls } from "./utils/eval_order.ts";
import { mangled_label } from "./utils/function_overload.ts";
import hoist_struct_params from "./utils/hoist_struct_params.ts";
import { is_owning_struct_type } from "./utils/ownership.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import type_name from "./utils/type_name.ts";

/**
 * Check a standalone anonymous struct literal `[ field = value, ... ]` used as
 * a first-class value. Each field's value is checked and its type inferred; the
 * literal is then materialized into an auto-generated struct (see
 * `get_or_create_anon_struct`) and the node is rewritten in place as a
 * constructor call to that struct's `#init`. Field access, destructuring,
 * assignment, return, and passing to functions then work automatically because
 * the value is an ordinary struct.
 *
 * A literal with a base, `[ .. <expr>, field = value, ... ]`, is checked
 * here too. When the base is a struct constructor call the node is rewritten
 * to that call with validated `field_overrides` (the construction pipeline);
 * any other value-struct base (factory call, plain variable) keeps the
 * AnonStructNode — the destination sites emit a copy of the base through the
 * ordinary assignment path (which enforces the mv-struct copy/mv rule)
 * followed by the override assignments.
 */
export default function check_anon_struct(node: AnonStructNode, status: CheckStatus): boolean {
	if (node.base) {
		return check_anon_struct_with_base(node, status);
	}
	const old_expected = status.expected_type;
	status.expected_type = undefined;

	let result = true;
	const fields: { name: string; type: Type }[] = [];
	const value_by_name = new Map<string, BaseNode>();
	const seen = new Set<string>();

	for (const field of node.fields) {
		if (seen.has(field.name)) {
			add_error(
				status,
				"duplicate_field_anonymous",
				`Duplicate field "${field.name}" in anonymous struct`,
				node.start,
			);
			status.expected_type = old_expected;
			return false;
		}
		seen.add(field.name);

		const hoisted_before = status.allocations.length;
		if (!check_node(field.value, status)) {
			result = false;
		} else {
			field.value = copy_borrowed_coalesce(field.value, status);
			keep_fields_first(node, field, hoisted_before, status);
		}
		const field_type = type_from_value_node(field.value, status);
		fields.push({ name: field.name, type: field_type });
	}
	status.expected_type = old_expected;

	const struct = get_or_create_anon_struct(fields, status);

	// The struct's `#init` params are in name-sorted order; pass the field
	// values in that same order.
	const sorted_names = fields.map((f) => f.name).sort((a, b) => a.localeCompare(b));

	const constructor = new FunctionCallNode(node.start, struct.name);
	constructor.params = node.fields.map((f) => f.value);
	constructor.type = new Type(struct.name);
	// The values run in the order they are written, not the sorted one.
	hoist_struct_params(constructor, status);
	if (fields.some((f, i) => f.name !== sorted_names[i])) {
		save_calls(constructor.params, status);
		constructor.written_order = fields.map((f) => sorted_names.indexOf(f.name));
	}
	fields.forEach((f, i) => value_by_name.set(f.name, constructor.params[i]));
	constructor.params = sorted_names.map((n) => value_by_name.get(n)!);

	replace_in_place(node, constructor);
	return result;
}

/**
 * Check `[ .. <base>, field = value, ... ]`. A constructor-call base collapses
 * onto the call as validated `field_overrides` — the exact shape the
 * destination sites already handle, so every position (declaration,
 * assignment, return, call argument) reuses the proven pipeline unchanged.
 * Other value-struct bases are validated here and built by the destination
 * sites as a base copy + override assignments.
 */
function check_anon_struct_with_base(node: AnonStructNode, status: CheckStatus): boolean {
	const old_expected = status.expected_type;
	status.expected_type = undefined;
	if (!check_node(node.base!, status)) {
		status.expected_type = old_expected;
		return false;
	}
	const base_type = type_from_value_node(node.base!, status);
	// Tuples have no overridable fields — their generated `_0`/`_1` fields
	// carry no defaults and the constructor takes them positionally — so the
	// spread has nothing to do (and every diagnostic would leak the mangled
	// `_Tuple_...` struct name). Reject the base explicitly.
	if (base_type?.tuple_types?.length || base_type?.name?.startsWith("_Tuple_")) {
		add_error(
			status,
			"struct_update_needs_struct",
			`'[ .. expr, ... ]' needs a struct base with overridable fields — a tuple (${type_name(base_type)}) has none; write the tuple literal directly`,
			node.base!.start,
		);
		status.expected_type = old_expected;
		return false;
	}
	if (base_type?.is_array) {
		add_error(
			status,
			"struct_update_needs_struct",
			`'[ .. expr, ... ]' needs a struct base — ${type_name(base_type)} is an array; use '+' to concatenate arrays`,
			node.base!.start,
		);
		status.expected_type = old_expected;
		return false;
	}
	const struct = base_type?.name
		? structs_named(status.structs, base_type.name).findLast((s) => !s.is_simple_type)
		: undefined;
	if (!struct || struct.is_class) {
		add_error(
			status,
			"struct_update_needs_struct",
			`'${base_type ? type_name(base_type) : "expression"}' is not a value struct — '[ .. expr, ... ]' needs a struct base`,
			node.base!.start,
		);
		status.expected_type = old_expected;
		return false;
	}
	// A bare-variable base is a COPY — the same rule as `var a = b`: an
	// mv struct cannot be byte-copied (both copies would free the same
	// backing data). `mv` transfers ownership; a constructor/factory base
	// is a fresh value, so no gate applies.
	if (
		node.base!.node_type === "value" &&
		!(node.base! as { is_moved?: boolean }).is_moved &&
		is_owning_struct_type(base_type, status)
	) {
		add_error(
			status,
			"cannot_copy_owning_value",
			`cannot copy '${base_type.name}' by value — it owns heap resources; use 'mv' to transfer it, or .copy() for a deep copy`,
			node.base!.start,
		);
		status.expected_type = old_expected;
		return false;
	}

	const seen = new Set<string>();
	let result = true;
	const hoisted_before_fields = status.allocations.length;
	for (const field of node.fields) {
		if (seen.has(field.name)) {
			add_error(
				status,
				"duplicate_field_anonymous",
				`Duplicate field "${field.name}" in anonymous struct`,
				node.start,
			);
			result = false;
			continue;
		}
		seen.add(field.name);
		const target = struct.fields.find((f) => f.name === field.name);
		if (!target) {
			add_error(
				status,
				"unknown_field_overrides",
				`Unknown field '${field.name}' in [ ... ] overrides for ${struct.name}`,
				field.value.start,
			);
			result = false;
			continue;
		}
		// Only defaulted fields may be overridden: a field without a default
		// is established by #init (possibly computed, e.g. `sum = x + y`) and
		// must not be clobbered after construction.
		if (!target.value) {
			add_error(
				status,
				"field_no_default",
				`Field '${field.name}' has no default; set it in ${struct.name}(...)`,
				field.value.start,
			);
			result = false;
			continue;
		}
		status.expected_type = target.type;
		const hoisted_before = status.allocations.length;
		if (!check_node(field.value, status)) {
			result = false;
		} else {
			field.value = copy_borrowed_coalesce(field.value, status);
			keep_fields_first(node, field, hoisted_before, status);
		}
		field.type = target.type;
	}
	status.expected_type = old_expected;
	node.type = new Type(struct.name);

	const base_call = node.base as unknown as FunctionCallNode;
	if (
		base_call.node_type === "func_call" &&
		structs_named(status.structs, base_call.name).some((s) => !s.is_simple_type)
	) {
		// `T(a, b) + [ a = 1 ]` was rejected as a likely typo — keep that rule:
		// an #init parameter is set positionally by the base, not overridden.
		// With several `#init`s, the rule follows the one the base resolved to
		// (its `mangled_name`), not whichever is declared first.
		const inits = struct.functions.filter((f) => f.name === "#init" && !f.is_copy_shell_init);
		const base_init =
			(base_call.mangled_name &&
				inits.find((f) => mangled_label(f, base_call.name) === base_call.mangled_name)) ||
			inits[0];
		const init_params = base_init?.params ?? [];
		for (const field of node.fields) {
			if (init_params.some((p) => p.name === field.name)) {
				add_error(
					status,
					"parameter_not_override",
					`'${field.name}' is a ${struct.name}(...) parameter, not a [ ... ] override`,
					field.value.start,
				);
				result = false;
			}
		}
		base_call.field_overrides = node.fields.map((f) => ({
			name: f.name,
			value: f.value,
			type: f.type,
		}));
		replace_in_place(node, base_call);
	} else if (result) {
		const values = node.fields.map((f) => f.value);
		node.base = keep_base_first(node.base!, base_type, values, hoisted_before_fields, status);
	}
	return result;
}

/**
 * Turn `target` into the checked base `source` call in place (every field,
 * like check_operation_node's `replace_node`), so any parent reference held
 * onto the `AnonStructNode` observes a `func_call` constructor instead. A
 * hand-picked subset would drop the checker's call stamps — `mangled_name`
 * (an overloaded `#init`'s label), the ref/move/owned param indices, the
 * validated `field_overrides` — and the build would call the wrong symbol.
 */
function replace_in_place(target: AnonStructNode, source: FunctionCallNode) {
	for (const key of Object.keys(target)) delete (target as any)[key];
	Object.assign(target, source);
	Object.setPrototypeOf(target, Object.getPrototypeOf(source));
	// Non-enumerable (set_resolved_function), so Object.assign skips it.
	if (source.resolved_function) {
		set_resolved_function(target as unknown as FunctionCallNode, source.resolved_function);
	}
}

/** Keep the fields before `field` ahead of its side effects (eval_order.ts). */
function keep_fields_first(
	node: AnonStructNode,
	field: AnonStructNode["fields"][number],
	hoisted_before: number,
	status: CheckStatus,
): void {
	const values = node.fields.map((f) => f.value);
	keep_values_first(values, node.fields.indexOf(field), hoisted_before, status);
	node.fields.forEach((f, i) => (f.value = values[i]));
}
