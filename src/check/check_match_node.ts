import add_error from "../add_error.ts";
import { call_returns_borrow, is_owned_scrutinee } from "../build_common/string_return_analysis.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { is_int_type, is_scalar_type } from "../built_in_types.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import BranchNode from "../nodes/BranchNode.ts";
import { is_block_node } from "../nodes/check_node_type.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import { expression_to_source } from "../nodes/expression_to_source.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import LetNode from "../nodes/LetNode.ts";
import MatchNode, { type MatchCase } from "../nodes/MatchNode.ts";
import type ReturnNode from "../nodes/ReturnNode.ts";
import type Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import check_block_node from "./check_block_node.ts";
import { type_contains_unresolved_param } from "./check_function_call_node.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import block_always_returns from "./utils/always_returns.ts";
import { payload_edges, report_invalidated_borrow } from "./utils/borrow.ts";
import { edge_fields, merge_borrows } from "./utils/borrow_edges.ts";
import clone_status from "./utils/clone_status.ts";
import complete_int_match from "./utils/complete_int_match.ts";
import { find_mono_enum } from "./utils/enum_mono.ts";
import { root_and_path_of } from "./utils/field_effects.ts";
import rewrite_flat_error_arms, { reject_flat_error_arms } from "./utils/flat_error_arms.ts";
import { merge_path_bounds, merge_scalar_bounds } from "./utils/flow_bounds.ts";
import fold_int_constant, { fits_int_type } from "./utils/fold_int_constant.ts";
import { unwrap_case_bindings } from "./utils/generic_arg_wrap.ts";
import lower_match_patterns, { has_rich_patterns } from "./utils/match_patterns.ts";
import { merge_null_state } from "./utils/may_be_null.ts";
import {
	outer_scope_moved,
	record_loop_exit_moves,
	union_moved_variables,
} from "./utils/moved_variables.ts";
import { report_partially_ended } from "./utils/must_end.ts";
import { type_owns_heap } from "./utils/ownership.ts";
import { park_allocations, restore_allocations } from "./utils/park_allocations.ts";
import { read_only_root } from "./utils/read_only.ts";
import {
	is_move_only,
	moves_binding,
	reject_borrowed_unwrap,
	take_moved_operand,
} from "./utils/take_owned.ts";
import { clone_type } from "./utils/tuple_struct.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import type_name from "./utils/type_name.ts";

export default function check_match_node(match_node: MatchNode, status: CheckStatus) {
	// The lowered `!! return` guard reads its result temp; a nullable left
	// is reported below as the coalesce's own error, not as a null read.
	const saved_allow_null = status.allow_null_value;
	if (match_node.from_early_exit) status.allow_null_value = true;
	match_node.value = take_moved_operand(match_node.value, status);
	check_node(match_node.value, status);
	status.allow_null_value = saved_allow_null;
	const match_type = type_from_value_node(match_node.value, status);
	match_node.value_type = match_type.name;

	// A generic struct's template method matching on a value whose type
	// still names the template's type parameter (`match self.take(n)` over
	// a `T ! E` result): its cases can't resolve until T is bound. Each
	// instantiation checks its own clone of the method (monomorphize), and
	// the template is never emitted.
	if (status.type_params.length > 0 && type_contains_unresolved_param(match_type, status)) {
		if (status.expected_type?.name) match_node.return_type = clone_type(status.expected_type);
		return;
	}

	// `const v = r !! return` lowered to this match: the scrutinee must be a
	// result with a success value (the coalesce's own diagnostics).
	if (match_node.from_early_exit) {
		const result_enum = find_mono_enum(match_type.name, status);
		const ok_case = result_enum?.cases.find((c) => c.name === "ok");
		let message: string | undefined;
		if (result_enum?.template_name === "UnitResult") {
			message = `a '!' unit result has no success value — discard it with 'var _ =' or propagate with '!'`;
		} else if (result_enum?.template_name !== "Result" || !ok_case?.params[0]) {
			message = match_type.is_nullable
				? `'!!' coalesces results — use '??' for a nullable ('${type_name(match_type)}')`
				: `'!!' needs a 'T ! E' result on the left — '${match_type.name || "value"}' is not a result type`;
		}
		if (message) {
			add_error(status, "result_coalesce_not_result", message, match_node.start);
			return;
		}
	}

	// `try expr catch { arms }` (ERRORS.md): the arms address the RESULT's
	// error side. Gate the scrutinee, then synthesize the success arm — its
	// value flows through as the expression's value — so the ordinary arm
	// typing (`->` arms are returns of the match) and exhaustiveness apply
	// unchanged, and `rewrite_flat_error_arms` below lowers the catch arms
	// into the generated matches the builders already understand.
	if (match_node.from_try) {
		if (!mount_try_catch(match_node, match_type, status)) return;
	} else if (reject_flat_error_arms(match_node, match_type, status)) {
		// `match` is the scrutinee's own cases only; the error side is
		// `try/catch`'s job. The report is the whole diagnostic — skip the
		// cascading unknown-case arm checks.
		return;
	}

	if (!match_node.from_try) complete_int_match(match_node, match_type, status);

	// Guards, or-patterns, nested/struct patterns and ranges lower into
	// plain one-level matches and `if`s before the arms are checked.
	// A `string` scrutinee lowers too: its literal arms become `==` tests,
	// since neither backend can switch on a string.
	// So does a number matched against a variable, which a C `case` can't name.
	const tests_by_equality =
		!!match_type &&
		!match_type.is_array &&
		match_node.cases.length > 0 &&
		(match_type.name === "string" ||
			(is_int_type(match_type.name) &&
				match_node.cases.some(
					(c) =>
						c.match_value.node_type === "value" &&
						status.values.some((v) => v.name === (c.match_value as ValueNode).value) &&
						fold_int_constant(c.match_value, status) === undefined,
				)));
	if (!match_node.from_try && (has_rich_patterns(match_node) || tests_by_equality)) {
		// Value position: under a binding or assignment, or every arm yields
		// (a `->` arm, or a block ending in `let`) — `return match …` sits
		// directly in its function's block on the stack.
		const parent = status.stack.at(-1);
		const arms_yield = [...match_node.cases.map((c) => c.branch), match_node.else_branch]
			.filter((b): b is BranchNode => !!b)
			.every((b) => b.statements.at(-1)?.node_type === "let");
		// A string match without `case _` directly in a block is a statement
		// (as a plain `int` match there would be): a `return match` on a
		// string needs its `case _` like any value match.
		const is_value =
			(!!parent && !is_block_node(parent)) ||
			(arms_yield &&
				!(tests_by_equality && !has_rich_patterns(match_node) && !match_node.else_branch));
		lower_match_patterns(match_node, match_type, status, is_value);
		if (has_rich_patterns(match_node) || (tests_by_equality && match_node.cases.length > 0)) {
			// The lowering reported; type the match as its consumer expects so
			// the report isn't followed by a cascade of mismatches.
			if (status.expected_type?.name) match_node.return_type = clone_type(status.expected_type);
			return;
		}
	}
	// An arm whose branch yields its own case BINDING transfers the payload
	// out as the match's value: `case .ok(v) -> v` (or `{ return v }`). The
	// scrutinee-temp cleanup must keep that payload alive and the join must
	// not dup it (the same contract `try/catch`'s synthesized success arm
	// uses). ONLY for call-shaped scrutinees: the match materializes those
	// into a temp it owns, so a moved-out payload would otherwise be freed
	// under the match's value. A variable/field scrutinee is OWNED by its
	// declaration, whose scope-exit reclaim still frees the payload — there
	// the join's dup is the correct copy contract. Conservative: one binding
	// per case, yielded directly.
	if (!match_node.from_try && scrutinee_is_owned_temp(match_node)) {
		mark_moved_out_case_bindings(match_node, status);
	}
	if (!match_node.from_try) mark_moved_tuple_bindings(match_node, match_type, status);

	// ERRORS_PLAN stage 5: flat error arms (`.notfound`, `LoadError.timeout`,
	// `LoadError(err)`) lower into the nested matches the builders already
	// understand. Runs before the arm loop so the synthesized structure is
	// what gets checked (and exhaustiveness applies per level). With flat
	// arms retired from plain `match`, this only fires for `try/catch`.
	rewrite_flat_error_arms(match_node, match_type, status);
	if (scrutinee_is_owned_temp(match_node)) own_moved_case_bindings(match_node, status);

	// The scrutinee's pending hoisted temps (an argument hoisted out of the
	// match value — `_param_0 = [1, 2, 3]`) belong to the STATEMENT this
	// match sits in: they must emit before the match value, which already
	// references them. The arm clones below copy status.allocations, and
	// promote_allocations would then attach the scrutinee's temps to a
	// branch binding — the C builder emits that binding's declaration
	// inside the arm while the match value still references the temp
	// (use of undeclared identifier `_param_0`). Park them for the arms
	// and restore afterwards.
	const scrutinee_allocations = park_allocations(status);

	status.stack.push(match_node);

	// The enclosing scope's values length when the arm clones are taken:
	// moved names whose innermost declaration sits at or beyond this index
	// are arm-local (a case binding or a fresh local) and must not merge.
	const arms_base = status.values.length;

	let branch_statuses: CheckStatus[] = [];

	for (let match_case of match_node.cases) {
		const old_expected_type = status.expected_type;
		status.expected_type = match_type;
		const errors = status.errors.length;
		check_node(match_case.match_value, status);
		status.expected_type = old_expected_type;
		const is_wrong = status.errors.length > errors;
		const case_type = type_from_value_node(match_case.match_value, status);
		// A constant converts to any integer type it fits.
		const constant =
			is_int_type(match_type.name) && fold_int_constant(match_case.match_value, status);
		const fits = typeof constant === "bigint" && fits_int_type(constant, match_type.name);
		if (match_type.name && case_type.name && match_type.name !== case_type.name && !fits) {
			add_error(
				status,
				"match_case_type",
				`Match case type ${type_name(case_type)} does not match value type ${type_name(match_type)}`,
				match_case.match_value.start,
			);
		}

		let case_status = clone_status(status);

		// Bind associated-data payloads as locals in the branch scope so the
		// bound names (e.g. `code` in `case .error(code)`) resolve.
		if (matchCaseHasParams(match_case) && match_type.name) {
			const enum_node = status.enums.find((e) => e.name === match_type.name);
			const case_name = extract_enum_case_name(match_case.match_value, match_type.name);
			const enum_case = enum_node?.cases.find((c) => c.name === case_name);
			if (!enum_case) {
				// (A case that is itself wrong has been reported.)
				if (case_name !== null || !is_wrong) {
					const written = case_name ?? (expression_to_source(match_case.match_value) || "this");
					add_error(
						status,
						"unknown_enum_case",
						`Unknown enum case: ${written} on ${match_type.name}`,
						match_case.match_value.start,
					);
				}
			} else if (enum_case.params.length !== match_case.params!.length) {
				add_error(
					status,
					"case_binding_count",
					`Case ${case_name} expects ${enum_case.params.length} binding(s), got ${match_case.params!.length}`,
					match_case.match_value.start,
				);
			} else {
				// A payload is lent from the matched value, so it is as read-only.
				// (Matching an element read, `xs.at(i)`, copies the element, so a
				// change would be lost.)
				const read_only =
					call_returns_borrow(match_node.value) ||
					(!is_owned_scrutinee(match_node.value) && !!read_only_root(match_node.value, status));
				for (let i = 0; i < match_case.params!.length; i++) {
					let type = enum_case.params[i].type;
					// (A scalar or string binding is a local copy, though a string's bytes
					// are still the payload's.)
					const is_scalar = !type.name || (is_scalar_type(type.name) && !type.is_array);
					const is_copy = is_scalar || type.name === "string";
					if (read_only && !is_copy) {
						type = clone_type(type);
						type.is_const_ref = true;
					}
					const case_path = `${case_name}.${enum_case.params[i].name}`;
					case_status.values.push({
						...edge_fields(is_scalar ? [] : payload_edges(match_node.value, case_path, status)),
						late_payload_reads: !is_copy && !type_owns_heap(type, status) ? [] : undefined,
						declaration: "var",
						name: match_case.params![i],
						type,
						is_set: true,
						case_binding_of:
							match_node.value.node_type === "value"
								? `'${(match_node.value as ValueNode).value}'`
								: "the matched value",
					});
				}
				// A wrapped payload (`Option<int?>.some(v)`, generic_arg_wrap)
				// binds the wrapper under a hidden name; the arm sees the
				// unwrapped value.
				const owned = is_owned_scrutinee(match_node.value);
				unwrap_case_bindings(
					match_case.params!,
					enum_case.params,
					match_case.branch,
					case_status,
					owned ? undefined : case_status.values.at(-1)?.case_binding_of,
				);
			}
		}

		check_block_node(match_case.branch, case_status);
		mark_lent_payloads(match_node, match_case, case_status);
		branch_statuses.push(case_status);
	}

	if (match_node.else_branch) {
		let else_status = clone_status(status);
		check_block_node(match_node.else_branch, else_status);
		branch_statuses.push(else_status);
	}

	status.stack.pop();

	// Restore the scrutinee's pending temps (plus anything the arms parked
	// here): the enclosing statement's promote attaches them ahead of
	// itself, before the match value that references them.
	restore_allocations(status, scrutinee_allocations);

	for (let [i, value] of status.values.entries()) {
		if (value.declaration === "const" && !value.is_set) {
			let set_count = branch_statuses.filter((bs) => bs.values[i]?.is_set).length;
			if (set_count === branch_statuses.length && branch_statuses.length > 0) {
				value.is_set = true;
			} else if (set_count > 0) {
				add_error(
					status,
					"const_not_fully_set",
					`Const set incompletely: ${value.name}`,
					match_node.start,
				);
			}
		}

		if (value.declaration === "var" && !value.is_set) {
			let set_count = branch_statuses.filter((bs) => bs.values[i]?.is_set).length;
			if (set_count === branch_statuses.length && branch_statuses.length > 0) {
				value.is_set = true;
			}
		}
	}

	// Moved-variable reconciliation across the arms (same merge as if/else):
	// the arm clones start from the parent's moved set, and a name stays
	// moved after the match only when every arm that can fall through ends
	// with it moved (both-moved ⇒ moved). An arm that always exits (a guard
	// case with return) contributes nothing — its path dies — and a possible
	// no-arm path (non-exhaustive match without else) joins the parent's own
	// facts, since that path leaves the match with the parent's state.
	{
		const contributors: Array<Set<string> | undefined> = [];
		branch_statuses.forEach((bs, i) => {
			const branch =
				i < match_node.cases.length ? match_node.cases[i].branch : match_node.else_branch;
			if (branch && !block_always_returns(branch)) {
				contributors.push(outer_scope_moved(bs, arms_base));
			} else {
				record_loop_exit_moves(bs, branch);
			}
		});
		if (!match_is_exhaustive(match_node, match_type, status)) {
			contributors.push(status.moved_variables);
		}
		report_partially_ended(contributors, status, match_node.start);
		if (contributors.length > 0) {
			status.moved_variables = union_moved_variables(contributors);
		}
	}

	// Bounds and path facts: kept only where every arm that falls through keeps them
	// (and the parent's own, for a possible no-arm path).
	{
		const arms: CheckStatus[] = [];
		branch_statuses.forEach((bs, i) => {
			const branch =
				i < match_node.cases.length ? match_node.cases[i].branch : match_node.else_branch;
			if (branch && !block_always_returns(branch)) arms.push(bs);
		});
		if (!match_is_exhaustive(match_node, match_type, status)) arms.push(status);
		merge_borrows(status, arms);
		merge_scalar_bounds(status, arms);
		merge_path_bounds(status, arms);
		merge_null_state(status, arms);
	}

	if (!match_node.else_branch) {
		check_exhaustiveness(match_node, match_type, status);
	}
}

/**
 * Whether every path through the match enters an arm — an else branch, or a
 * case set covering the whole matched enum/bool. The error-free counterpart
 * of check_exhaustiveness, used by the moved-variable reconciliation to
 * detect the fall-through-with-no-arm path (whose post-match state is the
 * parent's).
 */
function match_is_exhaustive(
	match_node: MatchNode,
	match_type: ReturnType<typeof type_from_value_node>,
	status: CheckStatus,
): boolean {
	if (match_node.else_branch) return true;
	if (!match_type.name) return false;

	const enum_node = status.enums.find((e) => e.name === match_type.name);
	if (enum_node) {
		const covered = new Set<string>();
		for (const match_case of match_node.cases) {
			const case_name = extract_enum_case_name(match_case.match_value, match_type.name);
			if (case_name) covered.add(case_name);
		}
		return enum_node.cases.every((c) => covered.has(c.name));
	}

	if (match_type.name === "bool") {
		const covered = new Set<string>();
		for (const match_case of match_node.cases) {
			if (match_case.match_value.node_type === "value") {
				const val = (match_case.match_value as ValueNode).value;
				if (val === "true" || val === "false") covered.add(val);
			}
		}
		return covered.has("true") && covered.has("false");
	}

	return false;
}

function check_exhaustiveness(
	match_node: MatchNode,
	match_type: ReturnType<typeof type_from_value_node>,
	status: CheckStatus,
) {
	if (!match_type.name) return;

	const enum_node = status.enums.find((e) => e.name === match_type.name);
	if (enum_node) {
		const covered = new Set<string>();
		for (const match_case of match_node.cases) {
			const case_name = extract_enum_case_name(match_case.match_value, match_type.name);
			if (case_name) covered.add(case_name);
		}
		const missing = enum_node.cases.map((c) => c.name).filter((n) => !covered.has(n));
		if (missing.length > 0) {
			add_error(
				status,
				"non_exhaustive_match",
				`Non-exhaustive match: missing cases ${missing.join(", ")}`,
				match_node.start,
			);
		}
		return;
	}

	if (match_type.name === "bool") {
		const covered = new Set<string>();
		for (const match_case of match_node.cases) {
			if (match_case.match_value.node_type === "value") {
				const val = (match_case.match_value as ValueNode).value;
				if (val === "true" || val === "false") covered.add(val);
			}
		}
		const missing: string[] = [];
		if (!covered.has("true")) missing.push("true");
		if (!covered.has("false")) missing.push("false");
		if (missing.length > 0) {
			add_error(
				status,
				"non_exhaustive_match",
				`Non-exhaustive match: missing cases ${missing.join(", ")}`,
				match_node.start,
			);
		}
		return;
	}

	add_error(
		status,
		"non_exhaustive_match",
		`Non-exhaustive match: missing cases — add a 'case _' arm`,
		match_node.start,
	);
}

function matchCaseHasParams(match_case: {
	match_value: BaseNode;
	branch: BranchNode;
	params?: string[];
}): boolean {
	return !!match_case.params && match_case.params.length > 0;
}

function extract_enum_case_name(
	node: import("../nodes/BaseNode.ts").default,
	enum_name: string,
): string | null {
	if (node.node_type === "value") {
		const vn = node as ValueNode;
		if (vn.is_enum_shorthand && vn.value.startsWith(enum_name + "_")) {
			return vn.value.substring(enum_name.length + 1);
		}
	}
	if (node.node_type === "access") {
		const an = node as AccessNode;
		if (an.access.node_type === "access_field") {
			const af = an.access as AccessFieldNode;
			if (an.target.node_type === "value") {
				const target = an.target as ValueNode;
				if (target.value === enum_name) {
					return af.name;
				}
			}
		}
	}
	return null;
}

/**
 * Synchronize a `try expr catch { ... }` node's arms for checking: gate the
 * scrutinee to a `T ! E` result, reject explicit `.ok`/`.fail` arms (they
 * compete with the synthesized structure), then prepend the success arm —
 * binding the ok payload and yielding it, so the match's return type infers T
 * and every catch arm is checked against it (the arm typing model: `->` arms
 * are returns of the match). In STATEMENT position a unit result (`out ! E`)
 * mounts too: nothing flows through, so the synthesized ok arm is EMPTY and
 * the catch arms may not yield values (block branches or `return`s only).
 * The mirror rule rejects a VALUE result in statement position — its ok arm
 * yields a value with no join target (the discard rule applies). An
 * expression-position unit result is rejected — its ok path would leave
 * the expression unassigned (propagate with `!`, discard with `var _ =`, or
 * match explicitly). Returns false when the gate reported (the caller skips
 * arm checking).
 */
function mount_try_catch(
	match_node: MatchNode,
	match_type: import("../nodes/Type.ts").default,
	status: CheckStatus,
): boolean {
	const result_enum = find_mono_enum(match_type.name, status);
	const ok_case = result_enum?.cases.find((c) => c.name === "ok");
	const fail_case = result_enum?.cases.find((c) => c.name === "fail");
	const result_like =
		result_enum?.template_name === "Result" || result_enum?.template_name === "UnitResult";
	// A unit result (`out ! E`) has no success VALUE to flow through. In
	// statement position that is fine — the ok path just falls through — so
	// only expression position rejects it.
	const unit_result = result_like && !ok_case?.params[0];
	if (!result_like || !fail_case?.params[0] || (unit_result && !match_node.is_statement)) {
		if (match_node.from_coalesce) {
			// A lowered `r !! fallback()`: the operator's own diagnostics.
			add_error(
				status,
				"unit_result_no_success",
				unit_result
					? `a '!' unit result has no success value — discard it with 'var _ =' or propagate with '!'`
					: match_type.is_nullable
						? `'!!' coalesces results — use '??' for a nullable ('${type_name(match_type)}')`
						: `'!!' needs a 'T ! E' result on the left — '${match_type.name || "value"}' is not a result type`,
				match_node.start,
			);
			match_node.coalesce_failed = true;
			return false;
		}
		// Propagate with `!`, discard with `var _ =`, or match the result
		// explicitly.
		add_error(
			status,
			"try_needs_result",
			`'try' needs a 'T ! E' result with a success value — '${type_name(match_type)}' has none; propagate with '!' or match it`,
			match_node.start,
		);
		return false;
	}
	// The mirror rule: a VALUE result (`T ! E`) in statement position has
	// nothing to receive the ok arm's value — mounting it used to fail
	// downstream with a confusing "Type mismatch in return" from the
	// synthesized ok arm (a statement has no join target). The discard rule
	// is the diagnostic. (The unit statement form passed the gate above and
	// still mounts.)
	if (match_node.is_statement && !unit_result) {
		add_error(
			status,
			"try_value_result",
			`'try' on a value result in statement position must be consumed — bind it ('var _ = try ...'), propagate with '!', or return it`,
			match_node.start,
		);
		return false;
	}

	reject_borrowed_unwrap(match_node.value, ok_case?.params[0]?.type, status);

	for (const arm of match_node.cases) {
		const arm_text = match_case_shorthand(arm.match_value);
		if (arm_text === ".ok") {
			add_error(
				status,
				"case_ok_in_try",
				`'case .ok' is the success side — 'try/catch' handles the error side; the success value flows through`,
				arm.match_value.start,
			);
			return false;
		}
		if (arm_text === ".fail") {
			add_error(
				status,
				"case_fail_with_catch",
				`'case .fail' competes with 'catch' — list the error cases flat (or bind a whole member with 'case E(err)')`,
				arm.match_value.start,
			);
			return false;
		}
	}

	// The unit form produces no match value: an arm that yields one (`->` or
	// a bare `let` — both parse to a single let statement) would be a silent
	// dead value with nothing to type it against. Block branches and
	// `return`s are the arm spellings.
	if (unit_result) {
		for (const arm of match_node.cases) {
			const statements = arm.branch.statements;
			if (statements.length === 1 && statements[0].node_type === "let") {
				add_error(
					status,
					"try_unit_result",
					`'try' on a unit result produces no value — its arms cannot '->' one; use a block branch '{ ... }' or 'return'`,
					arm.match_value.start,
				);
				return false;
			}
		}
		const ok_start = match_node.start;
		match_node.cases.unshift({
			match_value: new ValueNode(ok_start, ".ok"),
			branch: new BranchNode(ok_start),
		});
		return true;
	}

	const ok_start = match_node.start;
	const tmp = `_try_val_${status.var_name_counter.value++}`;
	const branch = new BranchNode(ok_start);
	const value = new ValueNode(ok_start, tmp);
	// A CALL-shaped scrutinee is materialized into a temp the match owns: the
	// success payload TRANSFERS OUT (stamp the branch value owned so the join
	// does not dup it, and record the case so the temp cleanup keeps it). A
	// variable/field scrutinee is owned by its declaration, whose reclaim
	// still frees the payload — there the ordinary copy contract applies
	// (the join dups the binding into the result).
	if (scrutinee_is_owned_temp(match_node)) {
		value.is_case_move = true;
		// The unit path returned above, so the ok payload exists here.
		match_node.payload_moved_out = [ok_case!.name];
	}
	branch.statements.push(new LetNode(ok_start, value));
	match_node.cases.unshift({
		match_value: new ValueNode(ok_start, ".ok"),
		branch,
		params: [tmp],
	});
	return true;
}

/** The arm pattern's shorthand spelling (`.case`), when it has one. */
function match_case_shorthand(pattern: BaseNode): string | undefined {
	if (pattern.node_type !== "value") return undefined;
	const value = (pattern as ValueNode).value;
	return value.startsWith(".") && value.length > 1 ? value : undefined;
}

/**
 * Whether the builders materialize the scrutinee into an OWNED temp (a call
 * — free function or method). Mirrors both match builders' `scrutinee_is_call`
 * gate: the temp is the match's own copy, so a moved-out payload would
 * otherwise be reclaimed under the match's value.
 */
function scrutinee_is_owned_temp(node: { value: BaseNode }): boolean {
	return is_owned_scrutinee(node.value);
}

/**
 * Stamp arms whose branch yields exactly their own case binding — the
 * payload TRANSFERS OUT as the match's value (`case .ok(v) -> v`,
 * `case .fail(err) { return err }`). The arm value joins the owned-branch
 * analysis (no boundary dup) and the case joins `payload_moved_out` (the
 * scrutinee cleanup keeps its payload). Restricted to single-payload cases
 * yielded by a single bare `let`/`return` statement — anything else keeps
 * the (freeing) copy contract.
 */
function mark_moved_out_case_bindings(match_node: MatchNode, status: CheckStatus): void {
	// A `return v` in a `T ! E` function doesn't hand `v` over as-is: the
	// return wraps it in the Result's `.ok`, whose constructor takes its own
	// copy. Moving the payload out would leave the original with no owner,
	// so such an arm leaves it to the scrutinee temp's reclaim.
	const func = status.stack.findLast((n) => n.node_type === "func") as FunctionNode | undefined;
	const returns_result = !!func?.returns_result;
	const scrutinee_enum = matched_enum(match_node, status);
	for (const arm of match_node.cases) {
		if (arm.params?.length !== 1) continue;
		const param = arm.params[0];
		const statements = arm.branch.statements;
		if (statements.length !== 1) continue;
		const statement = statements[0];
		const case_name = match_case_shorthand(arm.match_value)?.substring(1);
		const payload_type = scrutinee_enum?.cases.find((c) => c.name === case_name)?.params[0]?.type;
		// An arm that only matches its own binding, every inner arm of which
		// hands its payload over (or holds nothing owned): this case's payload
		// is handed over too (`case .fail(e) { match e { case .A(x) { return
		// x } ... } }`, widening an error set).
		// A return inside it that hands its binding on whole skips this
		// match's reclaim on its way out, whatever the other inner arms do.
		if (statement.node_type === "match" && case_name) {
			const handing = handing_returns(statement as MatchNode, param, payload_type, status);
			if (handing.length) match_node.handover_id ??= ++handover_ids;
			for (const ret of handing) {
				const ids = (ret.hands_over_matches ??= []);
				if (!ids.includes(match_node.handover_id!)) ids.push(match_node.handover_id!);
			}
		}
		if (
			statement.node_type === "match" &&
			case_name &&
			hands_payload_over(statement as MatchNode, param, payload_type, status)
		) {
			if (!match_node.payload_moved_out) match_node.payload_moved_out = [];
			if (!match_node.payload_moved_out.includes(case_name)) {
				match_node.payload_moved_out.push(case_name);
			}
			continue;
		}
		// The `.ok` wrapper copies a string; an owning enum (an error widened
		// into a larger set, or any enum value) is moved into its case.
		if (
			statement.node_type === "return" &&
			returns_result &&
			!is_owning_data_enum(payload_type, status)
		) {
			continue;
		}
		const yielded =
			statement.node_type === "let" || statement.node_type === "return"
				? (statement as { value?: BaseNode }).value
				: undefined;
		if (!yielded || yielded.node_type !== "value") continue;
		if ((yielded as ValueNode).value !== param) continue;
		(yielded as ValueNode).is_case_move = true;
		// The builders keep the payload alive only for a call scrutinee's temp.
		if (scrutinee_is_owned_temp(match_node)) (yielded as ValueNode).moves_payload = true;
		if (!case_name) continue;
		if (!match_node.payload_moved_out) match_node.payload_moved_out = [];
		if (!match_node.payload_moved_out.includes(case_name)) {
			match_node.payload_moved_out.push(case_name);
		}
	}
}

/**
 * An arm of an owned scrutinee that moves its binding out some other way
 * (`case .ok(v) { log(v.text); return v }`, `eat(mv v)` on one path): the
 * binding becomes a local of the arm, which owns the payload from the start
 * (`const v = mv _payload_N`), so its moves are any local's.
 */
function own_moved_case_bindings(match_node: MatchNode, status: CheckStatus): void {
	const scrutinee_enum = matched_enum(match_node, status);
	if (!scrutinee_enum) return;
	for (const arm of match_node.cases) {
		const params = arm.params;
		const case_name = match_case_shorthand(arm.match_value)?.substring(1);
		const enum_case = scrutinee_enum.cases.find((c) => c.name === case_name);
		if (!params?.length || !case_name || !enum_case) continue;
		if (match_node.payload_moved_out?.includes(case_name)) continue;
		const owned = params.map((_, i) => is_move_only(enum_case.params[i]?.type, status));
		if (!params.some((p, i) => owned[i] && moves_binding(arm.branch, p))) continue;
		// The reclaim is per case: every payload it would have freed moves.
		// (A case that also holds one with rules of its own keeps them all.)
		if (enum_case.params.some((p, i) => !owned[i] && type_owns_heap(p.type, status))) continue;
		for (const [i, name] of params.entries()) {
			if (!owned[i]) continue;
			const payload = `_payload_${status.var_name_counter.value++}`;
			const read = new ValueNode(arm.branch.start, payload);
			read.is_moved = true;
			read.is_case_move = true;
			params[i] = payload;
			if (name !== "_") {
				arm.branch.statements.unshift(
					new DeclarationNode(arm.branch.start, "private", "const", name, undefined, read),
				);
			}
		}
		(match_node.payload_moved_out ??= []).push(case_name);
	}
}

let handover_ids = 0;

/** The data enum a match's scrutinee is, if any. */
function matched_enum(match_node: MatchNode, status: CheckStatus) {
	const name = type_from_value_node(match_node.value, status)?.name;
	if (!name) return undefined;
	return status.enums.findLast((e) => e.name === name) ?? find_mono_enum(name, status);
}

function is_owning_data_enum(type: Type | undefined, status: CheckStatus): boolean {
	if (!type?.name || type.is_array) return false;
	const en =
		status.enums.findLast((e) => e.name === type.name) ?? find_mono_enum(type.name, status);
	return !!en?.has_associated_data && !!en.is_owning;
}

/**
 * Whether `inner` (a match over the binding `param` of type `param_type`, with no `else`) hands
 * every owned payload over: each case is in its `payload_moved_out`, or
 * owns nothing.
 */
function hands_payload_over(
	inner: MatchNode,
	param: string,
	param_type: Type | undefined,
	status: CheckStatus,
): boolean {
	if (inner.else_branch) return false;
	if (inner.value.node_type !== "value" || (inner.value as ValueNode).value !== param) return false;
	const en = binding_enum(param_type, status);
	if (!en?.has_associated_data) return false;
	return en.cases.every((c) => {
		const arm = inner.cases.find(
			(a) => match_case_shorthand(a.match_value)?.substring(1) === c.name,
		);
		if (!arm) return false;
		if (c.params.every((p) => !type_owns_heap(p.type, status))) return true;
		return !!handing_statement(arm, c, status);
	});
}

/** The enum a binding of type `param_type` is (its arm's scope, where the
 *  binding resolves, is gone by now). */
function binding_enum(param_type: Type | undefined, status: CheckStatus) {
	if (!param_type?.name) return undefined;
	return (
		status.enums.findLast((e) => e.name === param_type.name) ??
		find_mono_enum(param_type.name, status)
	);
}

/**
 * The arm's single statement when it hands its one owning enum binding on
 * whole: `return x` / `let x` (an enum case moves it in; inside a `T ! E`
 * function the return wraps it in `.fail` or a set member).
 */
function handing_statement(
	arm: MatchNode["cases"][number],
	c: { params: { type: Type }[] },
	status: CheckStatus,
): BaseNode | undefined {
	if (c.params.length !== 1 || arm.params?.length !== 1) return undefined;
	if (!is_owning_data_enum(c.params[0].type, status)) return undefined;
	const statements = arm.branch.statements;
	if (statements.length !== 1) return undefined;
	const statement = statements[0];
	if (statement.node_type !== "return" && statement.node_type !== "let") return undefined;
	const value = (statement as { value?: BaseNode }).value;
	if (value?.node_type !== "value" || (value as ValueNode).value !== arm.params[0])
		return undefined;
	return statement;
}

/** The `return`s of `inner` (a match over `param`) that hand their binding on whole. */
function handing_returns(
	inner: MatchNode,
	param: string,
	param_type: Type | undefined,
	status: CheckStatus,
): ReturnNode[] {
	if (inner.value.node_type !== "value" || (inner.value as ValueNode).value !== param) return [];
	const en = binding_enum(param_type, status);
	if (!en?.has_associated_data) return [];
	const out: ReturnNode[] = [];
	for (const arm of inner.cases) {
		const c = en.cases.find((ec) => `.${ec.name}` === match_case_shorthand(arm.match_value));
		if (!c) continue;
		const statement = handing_statement(arm, c, status);
		if (statement?.node_type === "return") out.push(statement as ReturnNode);
	}
	return out;
}

/**
 * An arm that moves a tuple binding out (`case .ok(v) -> res = mv v`) hands
 * the payload's strings to wherever it went: the payload's owner must not
 * free them as well. The case joins `payload_moved_out` (a call scrutinee's
 * temp keeps it), and a variable scrutinee is stamped so its scope-exit
 * reclaim is dropped (`scrutinee_payload_moved`; leak-never-dangle when
 * another case ran instead). A string binding needs none of this: moving it
 * takes a copy.
 */
function mark_moved_tuple_bindings(
	match_node: MatchNode,
	match_type: Type,
	status: CheckStatus,
): void {
	const enum_node = match_type?.name ? find_mono_enum(match_type.name, status) : undefined;
	if (!enum_node) return;
	for (const arm of match_node.cases) {
		if (!arm.params?.length) continue;
		const case_name = match_case_shorthand(arm.match_value)?.substring(1);
		const enum_case = enum_node.cases.find((c) => c.name === case_name);
		if (!case_name || !enum_case) continue;
		const moved = arm.params.some((param, i) => {
			const t = enum_case.params[i]?.type;
			const is_tuple =
				!!t && !t.is_array && (t.name === "tuple" || !!t.name?.startsWith("_Tuple_"));
			return is_tuple && stamp_payload_moves(arm.branch, param);
		});
		if (!moved) continue;
		if (match_node.value.node_type === "value" && !scrutinee_is_owned_temp(match_node)) {
			match_node.scrutinee_payload_moved = true;
		} else {
			if (!match_node.payload_moved_out) match_node.payload_moved_out = [];
			if (!match_node.payload_moved_out.includes(case_name)) {
				match_node.payload_moved_out.push(case_name);
			}
		}
	}
}

/**
 * Whether `node` contains `mv name`, stamping each such value
 * `moves_payload`: the store it feeds takes the payload's strings over.
 */
function stamp_payload_moves(node: unknown, name: string): boolean {
	if (!node || typeof node !== "object") return false;
	const n = node as { node_type?: string; value?: unknown; is_moved?: boolean };
	if (n.node_type === "value" && n.value === name && n.is_moved) {
		(node as ValueNode).moves_payload = true;
		return true;
	}
	let found = false;
	for (const child of Object.values(node)) {
		if (Array.isArray(child)) {
			for (const c of child) if (stamp_payload_moves(c, name)) found = true;
		} else if (child && typeof child === "object" && (child as { node_type?: string }).node_type) {
			if (stamp_payload_moves(child, name)) found = true;
		}
	}
	return found;
}

/**
 * Note which payload bindings the arm changed (MatchCase.lent_params). The
 * change is one to the matched variable too, which so can't be `const`, and
 * which an enclosing match's own payload binding may be.
 */
function mark_lent_payloads(node: MatchNode, match_case: MatchCase, status: CheckStatus): void {
	const changed = status.mutated_local_names;
	if (!changed) return;
	const lent = (match_case.params ?? []).filter((name) => {
		if (!changed.has(name)) return false;
		const type = status.values.findLast((v) => v.name === name)?.type;
		return !!type && is_inline_aggregate(type, status);
	});
	if (lent.length === 0) return;
	match_case.lent_params = lent;
	for (const name of lent) {
		const value = status.values.findLast((v) => v.name === name)!;
		for (const start of value.late_payload_reads ?? []) {
			report_invalidated_borrow(value, start, status);
		}
	}
	const root = root_and_path_of(node.value)?.root;
	if (root) changed.add(root);
}

/** A struct or enum held in place, not behind a `Box` or trait pointer. */
function is_inline_aggregate(type: Type, status: CheckStatus): boolean {
	if (!type.name || type.is_array || type.is_ref || type.is_view || type.is_nullable) return false;
	if (is_scalar_type(type.name) || type.name === "string") return false;
	return (
		structs_named(status.structs, type.name).some((s) => !s.is_class && !s.is_simple_type) ||
		status.enums.some((e) => e.name === type.name && e.has_associated_data)
	);
}
