import { enum_payload_destroy_struct } from "../build_common/destroy_analysis.ts";
import { is_array_element_read_value } from "../build_common/element_copy.ts";
import {
	drop_taken_temp,
	is_owned_scrutinee,
	match_arms_alias_payload_yields,
	takes_temp,
} from "../build_common/string_return_analysis.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { tuple_join_string_fields } from "../build_common/tuple_join_copies.ts";
import type { NirStmt } from "../nir/nir.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type EnumNode from "../nodes/EnumNode.ts";
import MatchNode from "../nodes/MatchNode.ts";
import type Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import build_auto_free, { emit_enum_payload_reclaim } from "./build_auto_free.ts";
import build_node from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { build_block_with_cursor } from "./emit_nir.ts";
import { record_moves_in_place } from "./utils/build_condition.ts";
import c_function_name from "./utils/c_function_name.ts";
import { enter_c_scope, leave_c_scope } from "./utils/c_scope.ts";
import c_type from "./utils/c_type.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";

/**
 * Whether a case payload of this type is a class/trait REFERENCE (rides as
 * `struct Tag *` in the tagged union — see build_enum_node). The match
 * binding for such a payload must declare the pointer form, and the mv
 * payload must be reclaimed when the enum value dies.
 */
function payload_is_reference(type: Type, status: BuildStatus): boolean {
	if (!type.name || type.is_array) return false;
	const struct = structs_named(status.structs, type.name).at(0);
	if (struct?.is_class) return true;
	return !!status.traits.find((t) => t.name === type.name);
}

/** Cases of this enum whose payloads the value OWNS and must reclaim. */
export function owning_payload_cases(enum_node: EnumNode, status: BuildStatus) {
	return enum_node.cases.filter((c) =>
		c.params.some(
			(p) =>
				p.type.name === "string" ||
				payload_is_reference(p.type, status) ||
				!!enum_payload_destroy_struct(p, status) ||
				// A tuple holding strings owns them (reclaimed field by field).
				!!tuple_join_string_fields(p.type, status) ||
				// A nested enum-with-data payload owns its own payloads — the
				// reclaim walks it through its `<T>_free_payloads` helper (the
				// same condition the enum-local auto-free uses).
				!!(p.type.is_array
					? undefined
					: status.enums.find((e) => e.name === p.type.name && e.has_associated_data)),
		),
	);
}

function enum_case_tag_name(match_value: string, enum_name: string): string | null {
	if (match_value.startsWith(enum_name + "_")) {
		return match_value.substring(enum_name.length + 1);
	}
	return null;
}

/** Extract the case tag from a match pattern node.
 *  Handles `Enum.caseName` (AccessNode) and mangled/bare value forms. */
function extract_case_tag(match_value: BaseNode, enum_name: string): string | null {
	if (match_value.node_type === "access") {
		const access = (match_value as AccessNode).access;
		if (access.node_type === "access_field") {
			return (access as AccessFieldNode).name;
		}
		return null;
	}
	if (match_value.node_type === "value") {
		const v = (match_value as ValueNode).value;
		// `.caseName` form
		if (v.startsWith(".")) return v.substring(1);
		// `Enum_caseName` mangled form
		return enum_case_tag_name(v, enum_name);
	}
	return null;
}

export default function build_match_node(
	node: MatchNode,
	status: BuildStatus,
	nir?: NirStmt & { kind: "switch_match" },
) {
	const old_scoped_declarations = status.scoped_declarations;
	status.scoped_declarations = [];

	const match_type = node.value;
	const saved_code = status.code;
	status.code = "";
	record_moves_in_place(status, () => build_node(match_type, status));
	const value_expr_raw = status.code;
	status.code = saved_code;

	const enum_name = node.value_type || null;

	const enum_node = enum_name ? status.enums.find((e) => e.name === enum_name) : undefined;
	const has_associated_data = !!enum_node && enum_node.has_associated_data;

	if (node.cases.length === 0 && node.else_branch) {
		// A match whose arms were all lowered into its body (rich patterns,
		// check/utils/match_patterns.ts): the body is the whole match. The
		// scrutinee may be a struct, which a C `switch` rejects.
		status.code += "{\n";
		status.scoped_declarations = enter_c_scope(status);
		build_block_with_cursor(node.else_branch, nir?.otherwise ?? undefined, status);
		build_auto_free(status);
		leave_c_scope(status);
		status.code += "}\n";
		status.scoped_declarations = old_scoped_declarations;
		return;
	}

	if (!has_associated_data) {
		// Simple (non-associated) enum: emit a C switch on the tag value.
		// A `bool` scrutinee switches on an int: clang warns on a switch
		// over a boolean value (-Wswitch-bool).
		const is_bool = type_from_value_node(node.value)?.name === "bool";
		status.code += is_bool ? "switch ((int)(" : "switch (";
		status.code += value_expr_raw;
		status.code += is_bool ? ")) {\n" : ") {\n";
		// A `break` in an arm targets the enclosing loop, not this switch.
		status.c_switch_depth = (status.c_switch_depth ?? 0) + 1;

		for (const [match_case_index, match_case] of node.cases.entries()) {
			status.scoped_declarations = enter_c_scope(status);
			status.code += "case ";
			// A `const` is a variable in C, which a `case` can't name.
			const known = (match_case.match_value as ValueNode).const_int;
			if (known !== undefined) status.code += `${known}L`;
			else build_node(match_case.match_value, status);
			status.code += ":\n";
			status.code += "{\n";
			build_block_with_cursor(match_case.branch, nir?.arms[match_case_index]?.branch, status);
			build_auto_free(status);
			leave_c_scope(status);
			status.code += "break;\n}\n";
		}

		if (node.else_branch) {
			status.scoped_declarations = enter_c_scope(status);
			status.code += "default:\n";
			status.code += "{\n";
			build_block_with_cursor(node.else_branch, nir?.otherwise ?? undefined, status);
			build_auto_free(status);
			leave_c_scope(status);
			status.code += "break;\n}\n";
		}

		status.c_switch_depth -= 1;
		status.code += "}\n";
		status.scoped_declarations = old_scoped_declarations;
		return;
	}

	// Associated-data enum: emit if/else-if chains comparing the tag, binding
	// each case's payload fields to the local names declared in the branch.
	// A scrutinee that is not a plain identifier (e.g. a call) must be
	// evaluated ONCE into a temp — reusing the raw expression text in each
	// case's tag test and payload binding would re-run it per case (triple
	// evaluation for a two-case match), and an enum-with-string-payload call
	// result owns heap strings that need a home for the scope-exit free.
	// (A `ref` parameter reads as `*e`.)
	let value_expr = value_expr_raw.startsWith("*") ? `(${value_expr_raw})` : value_expr_raw;
	const scrutinee_is_identifier = match_type.node_type === "value" && !takes_temp(match_type);
	// An arm moved the variable scrutinee's tuple payload out
	// (check_match_node): the variable no longer owns it.
	if (node.scrutinee_payload_moved && node.value.node_type === "value") {
		if (!status.moved) status.moved = new Set();
		status.moved.add(String((node.value as { value?: unknown }).value));
	}
	// Only CALL-shaped scrutinees become OWNED temps: their result blob would
	// otherwise point into the callee's dead frame (or be a temporary whose
	// payloads need a home). A variable/field-access scrutinee is a BORROW of
	// its owner's storage — the temp copy shares the payload pointers, and
	// freeing them at scope exit would dangle the owner's field.
	const scrutinee_is_call = is_owned_scrutinee(match_type);
	drop_taken_temp(match_type, status);
	let match_scrutinee_temps: string[] = [];
	// An OWNED temp blob is reclaimed at match end, so arm values that ALIAS
	// its payloads (a yield rooted at an arm binding) must strdup into the
	// join INSIDE the arm — force the string-join normalization for the whole
	// arm build (the consumers' `match_arms_alias_payload_yields` classification
	// agrees, so the join point does not strdup a second time).
	const old_join_owned = status.join_needs_owned_string;
	if (!scrutinee_is_identifier && scrutinee_is_call && match_arms_alias_payload_yields(node)) {
		status.join_needs_owned_string = true;
	}
	if (!scrutinee_is_identifier && scrutinee_is_call && enum_name) {
		const temp = `_match_val_${match_temp_counter++}`;
		status.code += `${c_type(enum_name)} ${temp} = ${value_expr_raw};\n`;
		value_expr = temp;
		// An array element read (`arr.at(i)`) borrows the slot: the array
		// still owns those payloads, so the temp must not free them.
		if (
			owning_payload_cases(enum_node!, status).length &&
			!is_array_element_read_value(match_type)
		) {
			match_scrutinee_temps.push(temp);
		}
	}

	// An exhaustive match (each case once, unguarded, no `else`) ends its
	// chain with a bare `else`: the tags can't miss, and without it a value
	// match leaves `_return_val` unset on clang's fall-through path
	// (-Wsometimes-uninitialized).
	const arm_tags = node.cases.map((c) => extract_case_tag(c.match_value, enum_node!.name));
	const last_tagged = arm_tags.findLastIndex((tag) => !!tag);
	const exhaustive =
		!node.else_branch &&
		node.cases.every((c) => !c.guard) &&
		arm_tags.every((tag) => !!tag) &&
		new Set(arm_tags).size === arm_tags.length &&
		enum_node!.cases.every((c) => arm_tags.includes(c.name));

	let first = true;
	for (const [match_case_index, match_case] of node.cases.entries()) {
		const case_tag = arm_tags[match_case_index];
		if (!case_tag) continue;

		if (!first && exhaustive && match_case_index === last_tagged) {
			status.code += `} else { // ${enum_node!.name}_${case_tag}\n`;
		} else {
			status.code += first ? "if (" : "} else if (";
			status.code += `${value_expr}.tag == ${enum_node!.name}_${case_tag}) {\n`;
		}
		first = false;

		// Bind payload fields to the branch's local names.
		const enum_case = enum_node!.cases.find((c) => c.name === case_tag);
		const outer_refs = [status.function_ref_params, status.ref_local_vars, status.ref_slot_vars];
		if (match_case.params) {
			// The bindings hide any alias of the same name for this arm.
			const names = match_case.params.map(c_function_name);
			const lent = (match_case.lent_params ?? []).map(c_function_name);
			const arm_refs = outer_refs.map((refs) => {
				const own = new Set(refs);
				for (const name of names) own.delete(name);
				for (const name of lent) own.add(name);
				return own;
			});
			[status.function_ref_params, status.ref_local_vars, status.ref_slot_vars] = arm_refs;
		}
		if (enum_case && match_case.params) {
			for (let i = 0; i < match_case.params.length; i++) {
				const field = enum_case.params[i];
				if (!field) continue;
				const is_ref = payload_is_reference(field.type, status);
				const decl = is_ref ? `struct ${field.type.name} *` : `${c_type(field.type.name)} `;
				// The binding is keyword-mangled like any C variable (`id` is
				// reserved in ObjC .m) — the block body references the mangled
				// form (see c_function_name). An arm need not read every
				// binding (`case .fail(e) { panic(...) }`), so it is marked
				// `unused` (no -Wunused-variable).
				const name = c_function_name(match_case.params[i]);
				const payload = `${value_expr}._data._${case_tag}.${field.name}`;
				if (match_case.lent_params?.includes(match_case.params[i])) {
					// The arm changes it: name the payload, not a copy.
					status.code += `${c_type(field.type.name)} *${name} = &${payload};\n`;
					if (!status.variable_types) status.variable_types = new Map();
					status.variable_types.set(name, field.type);
					continue;
				}
				status.code += `${decl}${name} __attribute__((unused)) = ${payload};\n`;
				if (is_ref) {
					// The binding holds the instance POINTER: track it so a
					// method call on the binding dispatches through the
					// vtable with the pointer (not its address) — mirroring
					// the trait-class local declaration machinery.
					if (!status.class_vars) status.class_vars = new Set();
					status.class_vars.add(match_case.params[i]);
					if (field.type.name) {
						if (!status.variable_types) status.variable_types = new Map();
						status.variable_types.set(match_case.params[i], field.type);
					}
				}
			}
		}

		status.scoped_declarations = enter_c_scope(status);
		// A jump out of this arm skips the match-end reclaim below: free the
		// arm's own payload (the only one live under this tag) on the way
		// out, unless the arm moves it out as its result.
		const arm_reclaim =
			match_scrutinee_temps.length && enum_case && !node.payload_moved_out?.includes(case_tag)
				? {
						emit: () => {
							for (const temp of match_scrutinee_temps) {
								for (const p of enum_case.params) {
									emit_enum_payload_reclaim(temp, enum_node!, enum_case, p, status);
								}
							}
						},
						loop_depth: status.c_loop_frame_depth?.length ?? 0,
						owner: status.current_function_name,
						match: node.handover_id,
					}
				: undefined;
		if (arm_reclaim) (status.exit_reclaims ??= []).push(arm_reclaim);
		build_block_with_cursor(match_case.branch, nir?.arms[match_case_index]?.branch, status);
		if (arm_reclaim) status.exit_reclaims!.pop();
		build_auto_free(status);
		leave_c_scope(status);
		[status.function_ref_params, status.ref_local_vars, status.ref_slot_vars] = outer_refs;
	}

	if (node.else_branch) {
		status.code += first ? "{\n" : "} else {\n";
		status.scoped_declarations = enter_c_scope(status);
		build_block_with_cursor(node.else_branch, nir?.otherwise ?? undefined, status);
		build_auto_free(status);
		leave_c_scope(status);
	}
	status.code += "}\n";
	status.join_needs_owned_string = old_join_owned;

	// The scrutinee temp dies with the match: free its owned payloads
	// (tag-guarded), mirroring the enum-local auto-free. The shared
	// per-payload reclaim covers strings, class/trait references, mv-struct
	// destroy walks, AND nested enum-with-data payloads (recursed through
	// their free_payloads helper). A case listed in `payload_moved_out` (the
	// `try/catch` success arm, or an arm yielding its own binding) transferred
	// its payload OUT as the match's value — the result owns it now, skip it.
	for (const temp of match_scrutinee_temps) {
		for (const c of enum_node!.cases) {
			if (node.payload_moved_out?.includes(c.name)) continue;
			for (const p of c.params) {
				emit_enum_payload_reclaim(temp, enum_node!, c, p, status);
			}
		}
	}

	status.scoped_declarations = old_scoped_declarations;
}

let match_temp_counter = 0;

/** Per-build reset: builds must be deterministic per process (the NIR
 *  byte-identity tests build the same program twice). */
export function reset_match_temp_counter() {
	match_temp_counter = 0;
}
