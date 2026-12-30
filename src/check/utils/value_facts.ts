import string_literal_length from "../../build_common/string_literal_length.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import { is_float_type, is_int_type } from "../../built_in_types.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import clone_node from "../../nodes/clone_node.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import type { PathBounds } from "../StackValue.ts";
import compound_index_bounds from "./compound_index_bounds.ts";
import { add_declared_facts, limits_of } from "./declared_facts.ts";
import { evaluate_numeric_or_bool, literal_text } from "./evaluate_const_condition.ts";
import {
	expr_to_string,
	int_literal,
	invalidate_token_facts,
	set_known_path_value,
	shift_offset_expr,
} from "./flow_bounds.ts";
import { starts_counter, stays_in_range, subtracted_range } from "./overflow.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * Everything the scope proves about `param`, as an entry called `name`: pushed
 * onto the scope, it lets a constraint that says `name` be evaluated against an
 * argument (check_function_call) or a returned value (check_return_contract).
 */
export default function value_facts(
	param: BaseNode,
	type: Type,
	name: string,
	status: CheckStatus,
): StackValue {
	let arg_value: number | boolean | undefined;
	if (param.node_type === "value") {
		const vn = param as ValueNode;
		if (/^[+-]?\d+$/.test(vn.value)) arg_value = parseInt(vn.value, 10);
		if (vn.value === "true") arg_value = true;
		if (vn.value === "false") arg_value = false;
		// Check for const variable references
		if (arg_value === undefined) {
			const decl = status.values.findLast((v) => v.name === vn.value);
			if (decl && typeof decl.const_value === "number") {
				arg_value = decl.const_value;
			}
		}
	}
	if (arg_value === undefined) {
		const evaluated = evaluate_numeric_or_bool(param, status);
		if (typeof evaluated === "number" || typeof evaluated === "boolean") {
			arg_value = evaluated;
		}
	}
	// Look up range info from the original variable (e.g. for-loop range variables)
	let range_lower: number | undefined;
	let range_upper: number | undefined;
	let upper_bound_exprs: string[] | undefined;
	let lower_bound_exprs: string[] | undefined;
	let upper_bound_inclusive_exprs: string[] | undefined;
	let lower_bound_inclusive_exprs: string[] | undefined;
	let upper_bound_expr: string | undefined;
	let lower_bound_expr: string | undefined;
	// Carry the argument's alias identity (e.g. `n` aliasing `list.length`),
	// so the constraint evaluator can prove `n - 1 < self.length` via the
	// alias-through-arithmetic path. Shifted by the constant for offset args.
	let alias_of: string | undefined;
	// Non-zero guard facts on the argument (`if n != 0` before the call).
	// Transferred under the PARAMETER's name on return — every
	// fact in the list describes the arg's value, so the identity is the
	// param's after substitution.
	let nonzero_exprs: string[] | undefined;
	if (param.node_type === "value") {
		const decl = status.values.findLast((v) => v.name === (param as ValueNode).value);
		if (decl) {
			range_lower = decl.range_lower;
			range_upper = decl.range_upper;
			upper_bound_exprs = decl.upper_bound_exprs;
			lower_bound_exprs = decl.lower_bound_exprs;
			upper_bound_inclusive_exprs = decl.upper_bound_inclusive_exprs;
			lower_bound_inclusive_exprs = decl.lower_bound_inclusive_exprs;
			nonzero_exprs = decl.nonzero_exprs;
			upper_bound_expr = decl.upper_bound_expr;
			lower_bound_expr = decl.lower_bound_expr;
			// Default to the argument's own path when the outer
			// declaration carries no alias: constraint targets name the
			// CALLEE params, while guard facts are recorded under the
			// CALLER's names, and the two meet only through aliases. A
			// bare `lo` passed for `start` resolves the target to `"lo"`,
			// matching facts phrased against `lo` — previously this only
			// worked when both happened to share a name.
			alias_of = decl.alias_of ?? expr_to_string(param, status);
		}
	} else if (subtraction_from_literal(param)) {
		// `5 - i` falls as `i` rises: only the numeric range carries over.
		const { left_value, right_value } = param as OperationNode;
		const c = parseInt((left_value as ValueNode).value, 10);
		const decl = status.values.findLast((v) => v.name === (right_value as ValueNode).value);
		if (decl) {
			const range = subtracted_range(c, decl);
			if (stays_in_range("up", "-", left_value, right_value, status)) {
				range_lower = range.range_lower;
			}
			if (stays_in_range("down", "-", left_value, right_value, status)) {
				range_upper = range.range_upper;
				if (range_upper !== undefined) upper_bound_exprs = [String(range_upper)];
			}
		}
	} else if (param.node_type === "op" && !is_float_type(type?.name ?? "")) {
		// Offset access like `arr.at(i - 1)` / `arr.at(i + 1)`: take the
		// base variable's proven bounds and shift them by the constant.
		const pop = param as OperationNode;
		if (pop.op === "+" || pop.op === "-") {
			let base_name: string | undefined;
			let base_path: string | undefined;
			let c = 0;
			if (
				pop.left_value.node_type === "value" &&
				/^[+-]?\d+$/.test((pop.left_value as ValueNode).value)
			) {
				c = parseInt((pop.left_value as ValueNode).value, 10);
				if (pop.right_value.node_type === "value") base_name = (pop.right_value as ValueNode).value;
			} else if (
				pop.right_value.node_type === "value" &&
				/^[+-]?\d+$/.test((pop.right_value as ValueNode).value)
			) {
				c = parseInt((pop.right_value as ValueNode).value, 10);
				if (pop.op === "-") c = -c;
				if (pop.left_value.node_type === "value") {
					base_name = (pop.left_value as ValueNode).value;
				} else if (pop.left_value.node_type === "access") {
					// A dotted-path base (e.g. `list.length - 1`): facts for
					// the path are recorded on the base VARIABLE ("list"),
					// so look up the base, and alias to the shifted full
					// path so alias-through-arithmetic can prove
					// `arg < list.length`.
					base_path = expr_to_string(pop.left_value, status);
					if (base_path) base_name = base_path.split(".")[0];
				}
			}
			// VARIABLE offset (`j + d`): the offset form of the base's own
			// stored facts cancels token-for-token (`j < n - d` + `d` =>
			// `j + d < n`); facts that don't cancel are dropped, and the
			// numeric ranges don't transfer (the shift is a runtime
			// value). Soundness rests on invalidate_token_facts: any
			// reassignment/shadow/ref-binding of the offset variable
			// sweeps every stored fact referencing it.
			let offset_token: string | undefined;
			let offset_token_sign = 1;
			if (!base_name && !base_path && int_literal(pop.left_value) === undefined) {
				const tok = (n: BaseNode): string | undefined =>
					n.node_type === "value" && /^[A-Za-z_]\w*$/.test((n as ValueNode).value)
						? (n as ValueNode).value
						: undefined;
				if (pop.left_value.node_type === "value" && tok(pop.right_value)) {
					base_name = (pop.left_value as ValueNode).value;
					offset_token = tok(pop.right_value);
					offset_token_sign = pop.op === "-" ? -1 : 1;
				} else if (pop.right_value.node_type === "value" && tok(pop.left_value)) {
					base_name = (pop.right_value as ValueNode).value;
					offset_token = tok(pop.left_value);
					offset_token_sign = pop.op === "-" ? -1 : 1;
				}
			}
			if (base_name) {
				const decl = status.values.findLast((v) => v.name === base_name);
				if (decl) {
					// (What the variable's own entry has may be about another of its fields.)
					const known = base_path?.includes(".")
						? facts_of_path(decl.path_bounds?.get(base_path))
						: decl;
					// `i >= 0` carries to `i + 1` only if the sum can't wrap
					// round to a negative, nor `i < n` to `i - 1` the other way.
					const sign = pop.op as "+" | "-";
					const fits_up = stays_in_range("up", sign, pop.left_value, pop.right_value, status);
					const fits_down = stays_in_range("down", sign, pop.left_value, pop.right_value, status);
					const shift = (exprs?: string[]) => exprs?.map((e) => shift_offset_expr(e, c));
					range_lower = known.range_lower !== undefined ? known.range_lower + c : undefined;
					range_upper = known.range_upper !== undefined ? known.range_upper + c : undefined;
					if (offset_token) {
						// The NUMERIC ranges computed above describe the BARE
						// base variable; the arg is `base + d` — transferring
						// them without adding d would UNDERSTATE the arg's
						// reach (the exact unsoundness this branch exists to
						// avoid: `i < buf.cap` verifying against j's range
						// while the real index runs to buf.cap - d + d).
						// Drop the upper; keep a PROVABLE lower only — for a
						// `+` token whose own range_lower is >= 0 the arg's
						// lower is the base's lower (the `i >= 0` half of
						// every Buffer contract). For `-` tokens the lower
						// needs d's MAXIMUM — unprovable here — dropped.
						range_upper = undefined;
						range_lower = undefined;
						if (offset_token_sign > 0 && known.range_lower !== undefined && fits_up) {
							const tok_decl = status.values.findLast((v) => v.name === offset_token);
							if (tok_decl?.range_lower !== undefined && tok_decl.range_lower >= 0) {
								range_lower = known.range_lower;
							}
						}
						// Token cancellation: keep only facts whose trailing
						// offset token matches (opposite sign cancels to the
						// bare base). Literal-tailed and token-tailed facts
						// with a mismatching token drop; bare facts would
						// GROW an offset (`x` => `x + d`) — true but useless
						// for matching `x`-shaped targets, so dropped too.
						const cancel = (exprs?: string[]): string[] | undefined => {
							if (!exprs) return undefined;
							const out: string[] = [];
							for (const e of exprs) {
								const m = e.match(new RegExp(`^(\\w+(?:\\.\\w+)*)\\s*([+-])\\s*${offset_token}$`));
								if (m && m[2] === (offset_token_sign > 0 ? "-" : "+")) {
									out.push(m[1]);
								}
							}
							return out.length > 0 ? out : undefined;
						};
						upper_bound_exprs = cancel(known.upper_bound_exprs);
						lower_bound_exprs = cancel(known.lower_bound_exprs);
						upper_bound_inclusive_exprs = cancel(known.upper_bound_inclusive_exprs);
						lower_bound_inclusive_exprs = cancel(known.lower_bound_inclusive_exprs);
						upper_bound_expr = undefined;
						lower_bound_expr = undefined;
					} else {
						upper_bound_exprs = shift(known.upper_bound_exprs);
						lower_bound_exprs = shift(known.lower_bound_exprs);
						upper_bound_inclusive_exprs = shift(known.upper_bound_inclusive_exprs);
						lower_bound_inclusive_exprs = shift(known.lower_bound_inclusive_exprs);
						upper_bound_expr = known.upper_bound_expr
							? shift_offset_expr(known.upper_bound_expr, c)
							: undefined;
						lower_bound_expr = known.lower_bound_expr
							? shift_offset_expr(known.lower_bound_expr, c)
							: undefined;
					}
					if (!fits_up) {
						range_lower = undefined;
						lower_bound_exprs = undefined;
						lower_bound_inclusive_exprs = undefined;
						lower_bound_expr = undefined;
					}
					if (!fits_down) {
						range_upper = undefined;
						upper_bound_exprs = undefined;
						upper_bound_inclusive_exprs = undefined;
						upper_bound_expr = undefined;
					}
					// A plain variable base aliases itself shifted (`q + 1`
					// is "q + 1"), so a sibling argument passed `q` meets it
					// through alias-through-arithmetic: `end >= start` in
					// `s.slice(q, q + 1)`. A variable offset (`j + d`) has
					// no constant shift to express.
					alias_of = !(fits_up && fits_down)
						? undefined
						: decl.alias_of
							? shift_offset_expr(decl.alias_of, c)
							: base_path !== undefined
								? shift_offset_expr(base_path, c)
								: offset_token === undefined
									? shift_offset_expr(base_name, c)
									: undefined;
				}
			}
		}
	} else if (param.node_type === "access") {
		// A field arg like `xs.length` or `buf.cap` may be declared to be
		// >= 0, and an equality-style
		// constraint (`count <= self.length`) can match it directly. Carry
		// the access string as an alias so the constraint evaluator can
		// recognise the non-negativity through the parameter name (the
		// aliasing is also used by the alias-through-arithmetic path for
		// `end <= self.length` against `end.alias_of = "text.length"`).
		const access = param as AccessNode;
		// (A field is a place, so facts about `self.xs.length` meet a constraint
		// on the parameter `self.xs` is passed for.)
		if (access.access.node_type === "access_field") {
			alias_of = expr_to_string(param, status);
		}
		// A field-path argument like `p.a` carries the bounds recorded for
		// exactly that path (e.g. from a field-referencing out-contract
		// `out.a >= 0 && out.a < xs.length` that substituted onto `p`), so
		// a downstream constraint on this parameter can verify against
		// them. Only path_bounds is consulted — the base variable's shared
		// bound arrays may hold bounds for a DIFFERENT field of the same
		// base, which must not leak across paths.
		const access_path = expr_to_string(param, status);
		if (access_path && access_path.includes(".")) {
			const base_decl = status.values.findLast((v) => v.name === access_path.split(".")[0]);
			const path_bounds = base_decl?.path_bounds?.get(access_path);
			if (path_bounds) {
				upper_bound_exprs = path_bounds.upper?.slice();
				lower_bound_exprs = path_bounds.lower?.slice();
				upper_bound_inclusive_exprs = path_bounds.upper_inclusive?.slice();
				lower_bound_inclusive_exprs = path_bounds.lower_inclusive?.slice();
				range_lower = path_bounds.range_lower;
				range_upper = path_bounds.range_upper;
			}
		}
	}
	// Compound index shapes the offset path can't summarize (`x % n`,
	// `x & 7`, `n / 2`, `lo + (hi - lo) / 2`, `n - 1 - i`): derive their
	// bounds from facts about the operands.
	const compound = compound_index_bounds(param, status);
	if (compound) {
		if (compound.nonnegative) {
			lower_bound_inclusive_exprs = [...(lower_bound_inclusive_exprs ?? []), "0"];
			if (range_lower === undefined) range_lower = compound.range_lower ?? 0;
		}
		if (compound.upper.length) {
			upper_bound_exprs = [...(upper_bound_exprs ?? []), ...compound.upper];
		}
		if (compound.upper_inclusive?.length) {
			upper_bound_inclusive_exprs = [
				...(upper_bound_inclusive_exprs ?? []),
				...compound.upper_inclusive,
			];
		}
		if (compound.range_upper !== undefined && range_upper === undefined) {
			range_upper = compound.range_upper;
		}
	}
	// Fold in bounds propagated from a nested call's return contract, so a
	// parameter constraint can verify against an inline call result
	// (e.g. `g.at(g.edge_target(e))`). Method calls arrive as an AccessNode
	// wrapping an AccessFunctionCallNode; free calls arrive directly.
	let nested_rb:
		| {
				upper: string[];
				lower: string[];
				upper_inclusive: string[];
				lower_inclusive: string[];
		  }
		| undefined;
	if (param.node_type === "func_call" || param.node_type === "access_func") {
		nested_rb = (param as FunctionCallNode).return_bounds;
	} else if (
		param.node_type === "access" &&
		(param as AccessNode).access.node_type === "access_func"
	) {
		nested_rb = ((param as AccessNode).access as AccessFunctionCallNode).return_bounds;
	}
	if (nested_rb) {
		upper_bound_exprs = [...(upper_bound_exprs ?? []), ...nested_rb.upper];
		lower_bound_exprs = [...(lower_bound_exprs ?? []), ...nested_rb.lower];
		upper_bound_inclusive_exprs = [
			...(upper_bound_inclusive_exprs ?? []),
			...nested_rb.upper_inclusive,
		];
		lower_bound_inclusive_exprs = [
			...(lower_bound_inclusive_exprs ?? []),
			...nested_rb.lower_inclusive,
		];
	}
	const facts: StackValue = {
		declaration: "const",
		name,
		type,
		is_set: true,
		const_value: arg_value,
		literal_text: literal_text(param, status),
		path_bounds:
			param.node_type === "value"
				? rename_path_bounds(
						status.values.findLast((v) => v.name === (param as ValueNode).value)?.path_bounds,
						(param as ValueNode).value,
						name,
					)
				: undefined,
		range_lower,
		range_upper,
		is_counter: starts_counter(type, param, status) || undefined,
		upper_bound_exprs,
		lower_bound_exprs,
		upper_bound_inclusive_exprs,
		lower_bound_inclusive_exprs,
		nonzero_exprs: nonzero_exprs?.map(() => name),
		upper_bound_expr,
		lower_bound_expr,
		alias_of,
	};
	if (param.node_type === "value" && (param as ValueNode).value.startsWith('"')) {
		const length = string_literal_length((param as ValueNode).value);
		if (length !== undefined) set_known_path_value(facts, `${name}.length`, length);
	}
	if (is_int_type(type?.name ?? "")) facts.known_limits = limits_of(param, status);
	if (type?.name === "string" && !type.is_array) facts.known_length = {};
	add_declared_facts(facts, param, facts.known_limits ?? {}, status);
	return facts;
}

/** Bounds that mention a changed variable may be about its old value. */
function without_name(exprs: string[] | undefined, name: string): string[] {
	const own = new RegExp(`(^|\\W)${name}(\\W|$)`);
	return (exprs ?? []).filter((e) => !own.test(e));
}

/** The path of `target` if it is one of the fields of the struct in `decl`: `p.a`. */
function own_field(target: BaseNode, decl: StackValue, status: CheckStatus): string | undefined {
	const path = target.node_type === "access" ? expr_to_string(target) : undefined;
	const [root, ...fields] = path?.split(".") ?? [];
	if (root !== decl.name || fields.length !== 1) return undefined;
	return structs_named(status.structs, decl.type.name).length > 0 ? path : undefined;
}

/**
 * Forget what other variables' facts say of the place a write to `target`, in
 * `decl`, changes: `n > p.a` once `p.a` is set, but not `n > p.b`.
 */
export function forget_written_place(
	target: BaseNode,
	decl: StackValue,
	status: CheckStatus,
): void {
	const field = own_field(target, decl, status);
	invalidate_token_facts(field ?? decl.name, status);
	if (!field) return;
	const is_changed = (expr: string | undefined) =>
		expr !== undefined && without_name([expr], field).length === 0;
	for (const v of status.values) {
		if (is_changed(v.alias_of)) v.alias_of = undefined;
		if (is_changed(v.defined_as)) v.defined_as = undefined;
	}
}

/**
 * The path facts of a struct variable that a write to `target`, one of its own
 * fields, leaves true: those on its other fields.
 */
export function sibling_field_facts(
	target: BaseNode,
	decl: StackValue,
	status: CheckStatus,
): Map<string, PathBounds> | undefined {
	const written = own_field(target, decl, status);
	if (!decl.path_bounds || !written) return undefined;
	const kept = new Map<string, PathBounds>();
	for (const [path, facts] of decl.path_bounds) {
		if (path === written || path.startsWith(`${written}.`)) continue;
		kept.set(path, {
			upper: without_name(facts.upper, written),
			lower: without_name(facts.lower, written),
			upper_inclusive: without_name(facts.upper_inclusive, written),
			lower_inclusive: without_name(facts.lower_inclusive, written),
			range_lower: facts.range_lower,
			range_upper: facts.range_upper,
		});
	}
	return kept.size > 0 ? kept : undefined;
}

/** After `p.a = value`, record what is known of an integer `value` on `p.a`. */
export function record_field_facts(target: BaseNode, value: BaseNode, status: CheckStatus): void {
	const path = expr_to_string(target, status);
	const type = type_from_value_node(value, status);
	if (!path?.includes(".") || type.is_array || type.is_nullable || !is_int_type(type.name)) return;
	const root = path.split(".")[0];
	const decl = status.values.findLast((v) => v.name === root);
	if (!decl) return;
	const facts = value_facts(value, type, path, status);
	const about_others = (exprs: string[] = []) => without_name(exprs, root);
	const exact = typeof facts.const_value === "number" ? facts.const_value : undefined;
	const same = facts.alias_of ? [facts.alias_of] : [];
	if (exact !== undefined) same.push(String(exact));
	const map = new Map(decl.path_bounds ?? []);
	map.set(path, {
		upper: about_others(facts.upper_bound_exprs),
		lower: about_others(facts.lower_bound_exprs),
		upper_inclusive: about_others([...(facts.upper_bound_inclusive_exprs ?? []), ...same]),
		lower_inclusive: about_others([...(facts.lower_bound_inclusive_exprs ?? []), ...same]),
		range_lower: exact ?? facts.range_lower,
		range_upper: exact === undefined ? facts.range_upper : exact + 1,
	});
	decl.path_bounds = map;
}

/**
 * The variable called `name`, or for a path (`r.pos`) the one it starts from, with the
 * bounds of that path. The variable's own may be about another of its fields.
 */
export function find_with_bounds(name: string, status: CheckStatus): StackValue | undefined {
	const value = status.values.findLast((v) => v.name === name);
	if (value || !name.includes(".")) return value;
	const root = status.values.findLast((v) => v.name === name.split(".")[0]);
	if (!root) return undefined;
	const facts = facts_of_path(root.path_bounds?.get(name));
	return {
		...root,
		range_lower: facts.range_lower,
		range_upper: facts.range_upper,
		upper_bound_expr: undefined,
		lower_bound_expr: undefined,
		upper_bound_exprs: facts.upper_bound_exprs,
		lower_bound_exprs: facts.lower_bound_exprs,
		upper_bound_inclusive_exprs: facts.upper_bound_inclusive_exprs,
		lower_bound_inclusive_exprs: facts.lower_bound_inclusive_exprs,
	};
}

/** A path's facts, named as a variable's are. */
function facts_of_path(
	facts: PathBounds | undefined,
): Pick<
	StackValue,
	| "range_lower"
	| "range_upper"
	| "upper_bound_expr"
	| "lower_bound_expr"
	| "upper_bound_exprs"
	| "lower_bound_exprs"
	| "upper_bound_inclusive_exprs"
	| "lower_bound_inclusive_exprs"
> {
	return {
		range_lower: facts?.range_lower,
		range_upper: facts?.range_upper,
		upper_bound_expr: undefined,
		lower_bound_expr: undefined,
		upper_bound_exprs: facts?.upper,
		lower_bound_exprs: facts?.lower,
		upper_bound_inclusive_exprs: facts?.upper_inclusive,
		lower_bound_inclusive_exprs: facts?.lower_inclusive,
	};
}

/**
 * The path facts rooted at `from` (`xs.length`, or `f.ships.length` for a
 * field path), renamed to be rooted at `to` (`self.length`), so a synthetic
 * parameter value sees the caller's facts under its own name. Facts on
 * other paths of the base are left out.
 */
export function rename_path_bounds(
	map: Map<string, PathBounds> | undefined,
	from: string,
	to: string,
): Map<string, PathBounds> | undefined {
	if (!map) return undefined;
	const prefix = `${from}.`;
	const renamed = new Map<string, PathBounds>();
	for (const [key, entry] of map) {
		if (key === from) renamed.set(to, entry);
		else if (key.startsWith(prefix)) renamed.set(`${to}.${key.slice(prefix.length)}`, entry);
	}
	return renamed.size > 0 ? renamed : undefined;
}

/** Whether `node` is `5 - i`: a number minus a variable. */
function subtraction_from_literal(node: BaseNode): boolean {
	if (node.node_type !== "op" || (node as OperationNode).op !== "-") return false;
	const { left_value, right_value } = node as OperationNode;
	return (
		left_value.node_type === "value" &&
		/^[+-]?\d+$/.test((left_value as ValueNode).value) &&
		right_value.node_type === "value" &&
		/^[A-Za-z_]\w*$/.test((right_value as ValueNode).value)
	);
}

/**
 * An entry of its own for each field of `value` that `term` names, where
 * `term` calls it `entry.name`. A variable's shared bounds may be about any of
 * its fields, so `if q.b < 10` would otherwise prove `p.a < 10` for a `q`
 * passed as `p`.
 */
export function field_facts(
	term: BaseNode,
	value: BaseNode,
	entry: StackValue,
	status: CheckStatus,
): StackValue[] {
	if (value.node_type !== "value" && value.node_type !== "access") return [];
	const found = new Map<string, StackValue>();
	// The rules look a guard up by either name of the path.
	const path_bounds = new Map(entry.path_bounds ?? []);
	for (const [path, bounds] of entry.path_bounds ?? []) {
		if (entry.alias_of && path.startsWith(`${entry.name}.`)) {
			path_bounds.set(entry.alias_of + path.slice(entry.name.length), bounds);
		}
	}
	const visit = (node: BaseNode): void => {
		const path = expr_to_string(node);
		if (node.node_type !== "access" || !path?.startsWith(`${entry.name}.`)) {
			child_nodes(node).forEach(visit);
			return;
		}
		if ((node as AccessNode).access.node_type !== "access_field" || found.has(path)) return;
		const field = clone_node(node) as AccessNode;
		let root = field;
		while (root.target.node_type === "access") root = root.target as AccessNode;
		root.target = clone_node(value);
		const facts = value_facts(field, new Type("int"), path, status);
		facts.path_bounds = path_bounds;
		facts.decl_depth = 0;
		found.set(path, facts);
		// The comparison rules look a field up by the variable `entry` stands for.
		if (entry.alias_of) {
			const alias = entry.alias_of + path.slice(entry.name.length);
			found.set(alias, { ...facts, name: alias });
		}
	};
	visit(term);
	return [...found.values()];
}
