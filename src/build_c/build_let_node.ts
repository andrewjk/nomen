import { has_null_chain } from "../build_common/null_chain.ts";
import { call_result_type, is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import { is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import {
	drop_taken_temp,
	is_owned_string_branch_value,
} from "../build_common/string_return_analysis.ts";
import { tuple_store_copies } from "../build_common/tuple_join_copies.ts";
import type GroupedNode from "../nodes/GroupedNode.ts";
import LetNode from "../nodes/LetNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import {
	nullable_value_flag_expr,
	recorded_tuple_fields,
	release_tuple_donor,
} from "./build_assignment_node.ts";
import { release_moved_heap_array } from "./build_assignment_node.ts";
import build_node from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import { c_view_string_arg } from "./utils/view_value.ts";

export default function build_let_node(node: LetNode, status: BuildStatus) {
	// Parentheses around a branching expression (`a && (b || f(x[i]))`, where
	// the checker lowers both operators to `if` expressions) don't make it a C
	// expression: build the inner node so it joins through its own branches.
	let inner = node.value;
	while (inner.node_type === "grouped") inner = (inner as GroupedNode).value;
	if (inner !== node.value && ["if", "match", "switch"].includes(inner.node_type)) {
		build_let_node(new LetNode(node.start, inner, node.type), status);
		return;
	}
	// A branch value that is itself a branching expression (a nested
	// `if cond -> a else -> b` inside a match or if arm) assigns the join
	// target through its OWN branch lets — emitting the `target = ` prefix
	// here would wrap a statement in an expression (`w = if (…) {…}` is
	// invalid C). Push the join target down instead; the nested if/match/
	// switch builds see the same return_assign.
	drop_taken_temp(node.value, status);
	const joins_through_branches =
		node.value.node_type === "if" ||
		node.value.node_type === "match" ||
		node.value.node_type === "switch";
	// Per-arm nullable-flag join (a nullable-typed arm set on a nullable
	// slot): each arm writes the value into return_assign AND its own
	// null-ness into the slot's `_has` flag. A `null` arm writes the flag
	// only — the slot's value bytes stay stale (every read is flag-guarded,
	// the same contract a plain `p = null` store keeps). A nested branching
	// arm joins through its own lets, which see the same flag target.
	const flag_target = joins_through_branches ? undefined : status.return_assign_flag;
	if (flag_target) {
		const value = node.value;
		if (value.node_type === "value" && (value as ValueNode).value === "null") {
			status.code += `${flag_target} = 0`;
			return;
		}
		const flag_expr = nullable_value_flag_expr(value, status);
		if (flag_expr) {
			status.code += `${status.return_assign} = `;
			build_node(value, status);
			status.code += `;\n${flag_target} = ${flag_expr}`;
			return;
		}
		// A nullable-returning CALL arm forwards its own `_ret_has` through
		// the hidden out-parameter protocol — aim it at the slot's flag;
		// anything else (a fresh non-nullable value) lands non-null.
		const ret = call_result_type(value);
		// (A `p?.x` arm writes it the same way, from its own null tests.)
		const call_is_nullable =
			(!!ret && (is_nullable_struct_type(ret, status) || is_nullable_scalar_type(ret, status))) ||
			has_null_chain(value);
		const old_flag = status.current_nullable_call_flag;
		if (call_is_nullable) status.current_nullable_call_flag = flag_target;
		status.code += `${status.return_assign} = `;
		build_node(value, status);
		status.current_nullable_call_flag = old_flag;
		if (!call_is_nullable) status.code += `;\n${flag_target} = 1`;
		return;
	}
	// An arm joining into a tuple that owns every string field: copy what
	// this value doesn't hand over (decided before the build, which moves).
	const tuple_join = status.tuple_join_owned;
	if (
		status.return_assign &&
		!joins_through_branches &&
		tuple_join?.target === status.return_assign
	) {
		const target = status.return_assign;
		const copies = tuple_store_copies(
			node.value,
			tuple_join.fields,
			status.heap_strings,
			(name) => recorded_tuple_fields(status, name),
			true,
		);
		status.code += `${target} = `;
		build_node(node.value, status);
		for (const f of copies) status.code += `;\n${target}.${f} = nomen_str_dup(${target}.${f})`;
		release_tuple_donor(node.value, status);
		return;
	}
	if (status.return_assign && !joins_through_branches) {
		status.code += `${status.return_assign} = `;
		// `view v = if c -> doc.head() else -> "none"`: a `string` arm is borrowed.
		const target = status.variable_types?.get(status.return_assign);
		if (target?.is_view && target.name === "string" && !target.is_array) {
			c_view_string_arg(node.value, status);
			return;
		}
		// Mixed string-join normalization: when the enclosing match/switch/if
		// expression has both owned (interpolation/concat/call) and non-owned
		// branches, strdup the non-owned values so the join variable owns its
		// result uniformly (freed once at scope exit; a literal would crash on
		// free, a borrow would free someone else's storage).
		// (A `null` arm of a `string?` join owns nothing: `{0}`.)
		const is_null = node.value.node_type === "value" && (node.value as ValueNode).value === "null";
		if (status.join_needs_owned_string && is_null) {
			status.code += `(nomen_string){0}`;
			return;
		}
		if (status.join_needs_owned_string && !is_owned_string_branch_value(node.value, status)) {
			status.code += `nomen_str_dup(`;
			build_node(node.value, status);
			status.code += `)`;
			return;
		}
	}
	build_node(node.value, status);
	// An `mv xs` arm moves only on its own path: clear the donor so its
	// (null-guarded) scope exit frees nothing.
	const v = node.value;
	if (
		status.return_assign &&
		v.node_type === "value" &&
		(v as ValueNode).is_moved &&
		status.heap_array_vars?.has((v as ValueNode).value) &&
		type_from_value_node(v)?.storage_kind === "heap_array"
	) {
		const cleared = release_moved_heap_array(v, status);
		if (cleared) status.code += `;\n${cleared} = NULL`;
	}
}
