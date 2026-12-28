import { ALL_FLOAT_TYPES } from "../../built_in_types.ts";
import { is_int_literal, parse_int_literal } from "../../int_literal.ts";
import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import OperationNode from "../../nodes/OperationNode.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import { compare, declared_terms, implies, limits_of } from "./declared_facts.ts";
import {
	field_at_path,
	known_nonnegative,
	expr_to_string,
	is_never_negative,
	is_never_zero,
	range_of_field,
	known_path_value,
	lookup_buffer_cap,
	numeric_interval,
} from "./flow_bounds.ts";
import { offset_stays_in_range, result_fits, subtracted_range } from "./overflow.ts";
import { is_class_type } from "./ownership.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * Parse a bound expression string of the form `name`, `name + c`, or
 * `name - c` into {base, offset}. Used for symbolic bound implication:
 * `i < base - 5` implies `i < base - 1` (same base, -5 <= -1). Returns
 * undefined for expressions that aren't a single variable plus an offset
 * (e.g. `self.items.cap`).
 */
function parse_offset_expr(expr: string): { base: string; offset: number } | undefined {
	let m = expr.match(/^(\w+(?:\.\w+)*)\s*-\s*(\d+)$/);
	if (m) return { base: m[1], offset: -parseInt(m[2], 10) };
	m = expr.match(/^(\w+(?:\.\w+)*)\s*\+\s*(\d+)$/);
	if (m) return { base: m[1], offset: parseInt(m[2], 10) };
	m = expr.match(/^(\w+(?:\.\w+)*)$/);
	if (m) return { base: m[1], offset: 0 };
	return undefined;
}

/**
 * Symbolic upper-bound implication: does `x < U` (or `x <= U`) guarantee
 * `x < target`? When both are `base ± c` forms with the same base, yes iff
 * U's offset <= target's offset (e.g. `x < len - 5` ⇒ `x < len - 1`).
 */
function upper_implies(bound_expr: string, target: string): boolean {
	const b = parse_offset_expr(bound_expr);
	const t = parse_offset_expr(target);
	if (!b || !t) return false;
	if (b.base !== t.base) return false;
	return b.offset <= t.offset;
}

/**
 * The largest value `decl` can hold, from literal bounds on it or on the
 * variables it is bounded by (`i < q`, `q <= 16` gives 15).
 */
function literal_ceiling(decl: StackValue, status: CheckStatus, depth = 0): number | undefined {
	let best: number | undefined;
	const note = (n: number | undefined) => {
		if (n !== undefined && Number.isFinite(n) && (best === undefined || n < best)) best = n;
	};
	if (decl.range_upper !== undefined) note(decl.range_upper - 1);
	const follow = (exprs: string[] | undefined, step: number) => {
		for (const e of exprs ?? []) {
			if (/^-?\d+$/.test(e)) {
				note(parseInt(e, 10) - step);
				continue;
			}
			const bound = depth < 3 ? parse_offset_expr(e) : undefined;
			const next = bound && status.values.findLast((v) => v.name === bound.base);
			if (!next || next === decl) continue;
			const top = literal_ceiling(next, status, depth + 1);
			if (top !== undefined) note(top + bound.offset - step);
		}
	};
	follow(decl.upper_bound_exprs, 1);
	follow(decl.upper_bound_inclusive_exprs, 0);
	return best;
}

/**
 * `E - d` where `d` is a variable known to be non-negative: returns `E`,
 * which `E - d` is at most. Undefined for any other shape.
 */
function without_nonnegative_term(expr: string, status: CheckStatus): string | undefined {
	const m = expr.match(/^(\w+(?:\.\w+)*)\s*-\s*([A-Za-z_]\w*)$/);
	if (!m) return undefined;
	const decl = status.values.findLast((v) => v.name === m[2]);
	if (!decl) return undefined;
	return known_nonnegative(decl) ? m[1] : undefined;
}

/**
 * Does a STRICT upper bound `x < bound_expr` imply `x <= target`? For
 * integers `x < U` is `x <= U - 1`, so it does iff `U - 1 <= T`: the same
 * base with the bound's offset at most one above the target's.
 */
function strict_implies_inclusive(bound_expr: string, target: string): boolean {
	const both_int = /^-?\d+$/.test(bound_expr) && /^-?\d+$/.test(target);
	if (both_int) return parseInt(bound_expr, 10) - 1 <= parseInt(target, 10);
	const b = parse_offset_expr(bound_expr);
	const t = parse_offset_expr(target);
	if (!b || !t) return false;
	if (b.base !== t.base) return false;
	return b.offset <= t.offset + 1;
}

/**
 * Symbolic lower-bound implication: does `x > L` (or `x >= L`) guarantee
 * `x > target`? Same base iff L's offset >= target's offset.
 */
function lower_implies(bound_expr: string, target: string): boolean {
	const b = parse_offset_expr(bound_expr);
	const t = parse_offset_expr(target);
	if (!b || !t) return false;
	if (b.base !== t.base) return false;
	return b.offset >= t.offset;
}

/**
 * Does an INCLUSIVE lower bound `x >= bound_expr` imply a STRICT lower
 * relation `x > target`? For integers: `>= E` implies `> T` iff
 * `E >= T + 1` — literal pairs compare numerically (`>= 2` ⟹ `> 1`),
 * symbolic pairs require the same base with bound offset >= target
 * offset + 1 (`>= n + 2` ⟹ `> n + 1`... ⟹ `> n`).
 */
function inclusive_lower_implies_strict(bound_expr: string, target: string): boolean {
	const both_int = /^-?\d+$/.test(bound_expr) && /^-?\d+$/.test(target);
	if (both_int) return parseInt(bound_expr, 10) >= parseInt(target, 10) + 1;
	const b = parse_offset_expr(bound_expr);
	const t = parse_offset_expr(target);
	if (!b || !t) return false;
	if (b.base !== t.base) return false;
	return b.offset >= t.offset + 1;
}

/**
 * The value at the start of `path`. With `in_caller`, not the `self` of the call
 * being checked, which stands for its receiver.
 */
function path_owner(path: string, status: CheckStatus, in_caller: boolean): StackValue | undefined {
	const name = path.split(".")[0];
	return status.values.findLast(
		(v) => v.name === name && !(in_caller && name === "self" && v.alias_of),
	);
}

/** The paths known to equal `path`: each is both at most and at least it. */
function equal_paths(path: string, status: CheckStatus): Set<string> {
	const found = new Set<string>();
	const seen = new Set<string>();
	for (const value of status.values.toReversed()) {
		// The `self` of the call being checked stands for its receiver, whose
		// own entry holds the facts. An outer value of the same name is hidden.
		if ((value.name === "self" && value.alias_of) || seen.has(value.name)) continue;
		seen.add(value.name);
		for (const [key, facts] of value.path_bounds ?? []) {
			const equal = facts.upper_inclusive?.filter((e) => facts.lower_inclusive?.includes(e)) ?? [];
			if (key === path) {
				for (const e of equal) if (parse_offset_expr(e)?.base.includes(".")) found.add(e);
			} else if (equal.includes(path)) {
				found.add(key);
			}
		}
	}
	found.delete(path);
	return found;
}

/** Set while `certain_outcome` asks. */
let only_certain = false;

/**
 * Whether a condition always holds or never does. `evaluate_const_condition` is
 * asked whether a constraint is met, so it also says false of `a >= 1` when `a`
 * is known to start at 0: some value fails it. An `if` on that may well run.
 */
export function certain_outcome(
	node: import("../../nodes/BaseNode.ts").default,
	status: CheckStatus,
): boolean | undefined {
	const before = only_certain;
	only_certain = true;
	try {
		const result = evaluate_const_condition(node, status);
		return result === "unsafe" ? undefined : result;
	} finally {
		only_certain = before;
	}
}

/**
 * Try to evaluate a condition at compile time.
 * Returns `true` if always true, `false` if it can fail (see
 * `certain_outcome`), `undefined` if unknown.
 */
export default function evaluate_const_condition(
	node: import("../../nodes/BaseNode.ts").default,
	status: CheckStatus,
): boolean | undefined | "unsafe" {
	if (node.node_type === "value") {
		return evaluate_value(node as ValueNode, status);
	}

	if (node.node_type === "op") {
		return evaluate_operation(node as OperationNode, status);
	}

	return undefined;
}

function evaluate_value(vn: ValueNode, status: CheckStatus): boolean | undefined | "unsafe" {
	if (vn.value === "true") return true;
	if (vn.value === "false") return false;

	// Look up const variable
	const decl = status.values.findLast((v) => v.name === vn.value);
	if (decl?.const_value !== undefined && typeof decl.const_value === "boolean") {
		return decl.const_value;
	}

	return undefined;
}

function evaluate_operation(
	op: OperationNode,
	status: CheckStatus,
): boolean | undefined | "unsafe" {
	// Check flow-sensitive bounds: if left side is a variable (or field access)
	// with a known upper/lower bound expression matching the right side,
	// the comparison is true.
	// E.g. inside `while j < list.length`, j has upper_bound_expr = "list.length",
	// so `j < self.length` (where self = list) evaluates to true.
	// Also handles field accesses: `self.length < self.items.cap` resolves
	// "self.length" as a variable name and checks its bounds.
	// Also handles literal < field access: `0 < self.values.cap` resolves
	// the field access via the recorded buffer cap and evaluates numerically.
	if (op.op === "<" || op.op === "<=" || op.op === ">" || op.op === ">=") {
		// `i + 1 > 0` follows from `i >= 0` only if `i + 1` can't wrap.
		for (const side of [op.left_value, op.right_value]) {
			if (!offset_stays_in_range(side, status)) return undefined;
		}
		const of_float = compare_float(op, status);
		if (of_float !== "not float") return of_float;
		if (limits_prove(op, status)) return true;
		// Numeric range path: evaluate the comparison using the variable's
		// proven numeric interval [lower, upper) and the right side's numeric
		// value. This handles offset accesses like `arr.at(i - 1)` and loop
		// bounds that resolve to constants. Returns true/false/undefined; a
		// strict upper bound that allows the index to equal the length is
		// "unsafe" (off-by-one OOB).
		const num = evaluate_numeric_comparison(op, status);
		if (num === true) return true;
		if (num === "unsafe") return num;
		// String/flow-bounds evaluation (guards, aliases, exact-length
		// mirrors, the non-negative shortcut). A flow fact proving the
		// comparison TRUE beats a numeric false: the numeric side can answer
		// false from an exact-length fact while a TRANSIENT guard proves the
		// comparison holds on the evaluated path — the negated left operand
		// of `||` (`i >= xs.length || xs.at(i) == 7` records `i <
		// xs.length` for the right operand under short-circuit semantics).
		// When no flow fact answers, a numeric false is definitive
		// (provably-out-of-bounds accesses report "not satisfied").
		// `equal_path` stands in for a right side it is known to equal.
		const decide_by_flow = (equal_path?: string): boolean | undefined | "unsafe" => {
			// Container lengths/capacities (.length/.cap/.count/.size) are always
			// non-negative, so `0 <= x.length` and `x.length >= 0` always hold —
			// even when the concrete length is unknown at compile time. This lets a
			// literal 0 index verify a `start >= 0 && start <= self.length` style
			// constraint without forcing a runtime guard.
			if (
				(op.op === "<=" &&
					is_zero(op.left_value, status) &&
					is_nonnegative_access(op.right_value, status)) ||
				(op.op === ">=" &&
					is_zero(op.right_value, status) &&
					is_nonnegative_access(op.left_value, status))
			) {
				return true;
			}
			// `-1 < xs.length`: a negative number is below any length.
			const is_negative = (side: typeof op.left_value) => {
				const value = evaluate_numeric_or_bool(side, status);
				return typeof value === "number" && value < 0;
			};
			const [small, big] =
				op.op[0] === "<" ? [op.left_value, op.right_value] : [op.right_value, op.left_value];
			if (is_negative(small) && is_nonnegative_access(big, status)) return true;
			let left_var: string | undefined;
			let left_offset = 0;
			if (op.left_value.node_type === "value") {
				left_var = (op.left_value as ValueNode).value;
			} else if (op.left_value.node_type === "access") {
				left_var = expr_to_string(op.left_value, status);
			} else if (op.left_value.node_type === "op") {
				const lop = op.left_value as OperationNode;
				if (lop.op === "+" || lop.op === "-") {
					if (
						lop.left_value.node_type === "value" &&
						/^[+-]?\d+$/.test((lop.left_value as ValueNode).value)
					) {
						// (`5 - i` isn't `i` shifted; its range was compared above.)
						left_offset = parseInt((lop.left_value as ValueNode).value, 10);
						if (lop.op === "+" && lop.right_value.node_type === "value")
							left_var = (lop.right_value as ValueNode).value;
					} else if (
						lop.right_value.node_type === "value" &&
						/^[+-]?\d+$/.test((lop.right_value as ValueNode).value)
					) {
						left_offset = parseInt((lop.right_value as ValueNode).value, 10);
						if (lop.op === "-") left_offset = -left_offset;
						if (lop.left_value.node_type === "value")
							left_var = (lop.left_value as ValueNode).value;
					}
				}
			}

			let left_decl: ReturnType<typeof status.values.findLast> | undefined;
			if (left_var) {
				left_decl = status.values.findLast((v) => v.name === left_var);
				// For dotted names like "self.length", bounds are stored on the base
				// variable "self" with key "self.length" in upper_bound_exprs.
				if (!left_decl && left_var.includes(".")) {
					const base = left_var.split(".")[0];
					left_decl = status.values.findLast((v) => v.name === base);
				}
				const right_str = equal_path ?? expr_to_string(op.right_value, status);
				// When the left operand carries a constant offset (e.g. `at(i + 1)`
				// checks `i + 1 < len`), shift the target by the same offset so we
				// compare against the stored bound on the bare variable `i`.
				let target_str = right_str;
				if (target_str && left_offset !== 0) {
					target_str = `${target_str} ${left_offset >= 0 ? "-" : "+"} ${Math.abs(left_offset)}`;
				}

				// `xs.length - 1`, passed as the index of a list as long as `xs`.
				const alias =
					equal_path && left_decl?.name === left_var && left_decl.alias_of
						? parse_offset_expr(left_decl.alias_of)
						: undefined;
				if (alias && alias.base === equal_path) {
					const shift = alias.offset + left_offset;
					if (op.op === "<" && shift < 0) return true;
					if (op.op === "<=" && shift <= 0) return true;
				}

				// Algebraic same-base identities: `X + c OP X` is decidable from
				// the offset alone (integers): `X + c < X` iff c < 0, `X + c <= X`
				// iff c <= 0, and mirrored for `>`/`>=`. This proves the common
				// last-element shape `list.at(list.length - 1)`, whose index is
				// the constraint's own bound base shifted by a constant — no
				// stored flow fact can express `X - c < X`.
				if (left_var && right_str && !right_str.includes(" ")) {
					const right_base = parse_offset_expr(right_str);
					const left_base = parse_offset_expr(left_var);
					if (
						right_base &&
						left_base &&
						right_base.base === left_base.base &&
						right_base.offset === left_base.offset
					) {
						if (op.op === "<" && left_offset < 0) return true;
						if (op.op === "<=" && left_offset <= 0) return true;
						if (op.op === ">" && left_offset > 0) return true;
						if (op.op === ">=" && left_offset >= 0) return true;
					}
				}

				if (op.op === "<" || op.op === "<=") {
					if (left_decl?.upper_bound_exprs?.length && target_str) {
						if (left_decl.upper_bound_exprs.includes(target_str)) {
							// Facts on LEAKED scope values (a library body's synthetic
							// entries that outlived their check — no decl_depth, not a
							// param) must not discharge user constraints: the names
							// collide across contexts ("i < self.length" binds a
							// different receiver in each). Real locals carry
							// decl_depth; real params carry is_param.
							if (left_decl.decl_depth !== undefined || left_decl.is_param === true) {
								return true;
							}
						}
						// Literal loop bound + pinned length: `while l < 8`
						// records the exclusive literal upper bound "8"; a
						// `zi.cap == 8` equality guard pins the target path
						// (an exact path fact, `known_path_value`). The
						// numeric comparison discharges the constraint — the
						// resident-kernel kernel loop's shape (`while l < 8`
						// guarding `zi.load_float(l)` under `zi.cap == 8`).
						// Exclusive bounds (op `<`) satisfy `bound ≤ known`;
						// inclusive ones need `bound + 1 ≤ known`. No
						// decl_depth/is_param gate: the literal bound is a
						// numeric fact copied from the caller's real variable
						// at THIS call site — the string-collision hazard the
						// includes-check's gate guards against cannot express
						// itself as a numeral.
						if (target_str.includes(".")) {
							const lit = left_decl.upper_bound_exprs.find((e) => /^\d+$/.test(e));
							if (lit !== undefined) {
								const known = known_path_value(target_str, status);
								if (known !== undefined && Number(lit) + (op.op === "<=" ? 1 : 0) <= known) {
									return true;
								}
								// Or a lower-bound guard on the target: `x < 8` and
								// `xs.length >= 8` give `x < xs.length` (a masked
								// index, `xs.at(h & 7)`).
								if (
									evaluate_const_condition(
										new OperationNode(0, ">=", op.right_value, new ValueNode(0, lit)),
										status,
									) === true
								) {
									return true;
								}
							}
						}
						// Symbolic: a tighter stored bound (e.g. `len - 5`) implies a
						// looser target (e.g. `len - 1`).
						if (left_decl.upper_bound_exprs.some((u) => upper_implies(u, target_str!))) {
							return true;
						}
						// Integers: a strict `x < U` is `x <= U - 1`, so it proves an
						// inclusive target one lower (`q < s.length` gives
						// `q + 1 <= s.length`, the `s.slice(q, q + 1)` end).
						if (
							op.op === "<=" &&
							left_decl.upper_bound_exprs.some((u) => strict_implies_inclusive(u, target_str!))
						) {
							return true;
						}
						// A variable subtracted from the bound: `x < E - d` with
						// `d >= 0` gives `x < E` (and so anything `x < E` proves).
						// `d` can't change under the fact: reassigning it sweeps
						// every fact naming it (invalidate_token_facts).
						if (
							left_decl.upper_bound_exprs.some((u) => {
								const base = without_nonnegative_term(u, status);
								return (
									base !== undefined && (base === target_str || upper_implies(base, target_str!))
								);
							})
						) {
							return true;
						}
						// Transitive: a bound `x < V` plus `V < target` (where V is a
						// variable with its own upper bound) implies `x < target`.
						// E.g. `for i of 0 .. n` (i < n) inside `if n < arr.length`
						// (n < arr.length) ⇒ i < arr.length.
						for (const u of left_decl.upper_bound_exprs) {
							const v = parse_offset_expr(u);
							// offset < 0 (a TIGHTER intermediate, `i < base - c`)
							// proves everything the bare base proves: relax to
							// `i < base` and continue the chain from it. This is
							// what lets `while i < a.cap - 1` chain through a
							// mirrored `b.cap >= a.cap` guard to `i < b.cap`.
							if (v && v.offset <= 0 && u !== target_str) {
								const vdecl = status.values.findLast((vv) => vv.name === v.base);
								// A dotted intermediate (`i < a.cap`) consults the base
								// variable's PATH entry: the mirrored guard recording
								// (`b.cap >= a.cap`) put `b.cap` on a.cap's inclusive
								// upper, so the chain i < a.cap <= b.cap closes here.
								const vpath = v.base.includes(".")
									? status.values
											.findLast((vv) => vv.name === v.base.split(".")[0])
											?.path_bounds?.get(v.base)
									: undefined;
								if (vpath) {
									if (vpath.upper?.includes(target_str!)) return true;
									if (vpath.upper_inclusive?.includes(target_str!)) return true;
								}
								if (vdecl?.upper_bound_exprs?.includes(target_str!)) return true;
								if (vdecl?.upper_bound_inclusive_exprs?.includes(target_str!) && op.op === "<=") {
									return true;
								}
								// Transitive through inclusive: `i < n` (strict) and
								// `n <= target` together imply `i < target` (since
								// i < n <= target ⇒ i < target). This lets a hoisted
								// `if n <= buf.cap { while i < n { buf.load(i) } }`
								// verify without per-iteration guards.
								if (op.op === "<" && vdecl?.upper_bound_inclusive_exprs?.includes(target_str!)) {
									return true;
								}
							}
						}
					}
					// An inclusive upper bound (`x <= E`) only satisfies an
					// inclusive constraint (`x <= E`), NOT a strict one
					// (`x < E`) — otherwise `x <= len` would wrongly
					// satisfy `x < len` and miss an off-by-one OOB.
					// Like the strict path above, an inclusive bound chains:
					// `x <= V` plus `V </<= target` implies `x <= target`
					// (both `x <= V <= T` and `x <= V < T` give `x <= T`).
					if (op.op === "<=" && left_decl?.upper_bound_inclusive_exprs?.length && target_str) {
						if (left_decl.upper_bound_inclusive_exprs.includes(target_str)) {
							return true;
						}
						if (left_decl.upper_bound_inclusive_exprs.some((u) => upper_implies(u, target_str!))) {
							return true;
						}
						for (const u of left_decl.upper_bound_inclusive_exprs) {
							const v = parse_offset_expr(u);
							// Same relaxation: `i <= base - c` (c >= 1) implies
							// `i < base`, which implies any inclusive upper on base.
							if (v && v.offset <= 0 && u !== target_str) {
								const vdecl = status.values.findLast((vv) => vv.name === v.base);
								const vpath = v.base.includes(".")
									? status.values
											.findLast((vv) => vv.name === v.base.split(".")[0])
											?.path_bounds?.get(v.base)
									: undefined;
								if (vpath) {
									if (vpath.upper?.includes(target_str!)) return true;
									if (vpath.upper_inclusive?.includes(target_str!)) return true;
								}
								if (vdecl?.upper_bound_exprs?.includes(target_str!)) return true;
								if (vdecl?.upper_bound_inclusive_exprs?.includes(target_str!)) return true;
							}
						}
					}
					// Strict through an inclusive link: `x <= V` (or `x <= V - c`)
					// and `V < target` give `x < target`, since x <= V < target.
					if (op.op === "<" && left_decl?.upper_bound_inclusive_exprs?.length && target_str) {
						for (const u of left_decl.upper_bound_inclusive_exprs) {
							const v = parse_offset_expr(u);
							if (!v || v.offset > 0 || u === target_str) continue;
							const vdecl = status.values.findLast((vv) => vv.name === v.base);
							const vpath = v.base.includes(".")
								? status.values
										.findLast((vv) => vv.name === v.base.split(".")[0])
										?.path_bounds?.get(v.base)
								: undefined;
							if (vpath?.upper?.includes(target_str)) return true;
							if (
								vdecl?.upper_bound_exprs?.some(
									(w) => w === target_str || upper_implies(w, target_str!),
								)
							) {
								return true;
							}
						}
					}
					// Off-by-one: a STRICT constraint `x < E` is guarded
					// only by an INCLUSIVE bound `x <= E` on the SAME E. That
					// bound allows `x == E`, which violates `x < E`, so the
					// access can read/write one element past the end. Flag it as
					// provably unsafe (the call site rejects it for every type).
					if (
						op.op === "<" &&
						left_decl?.upper_bound_inclusive_exprs?.length &&
						target_str &&
						left_decl.upper_bound_inclusive_exprs.includes(target_str)
					) {
						return "unsafe";
					}
					if (left_decl?.upper_bound_expr && target_str) {
						// Only a STRICT upper bound (`x < E`) may satisfy a strict
						// constraint; an inclusive bound (`x <= E`, stored only in
						// upper_bound_inclusive_exprs and mirrored in upper_bound_expr
						// for back-compat) must NOT satisfy `x < E` (off-by-one OOB).
						if (
							target_str === left_decl.upper_bound_expr &&
							left_decl.upper_bound_exprs?.includes(target_str)
						) {
							return true;
						}
						if (
							left_decl.upper_bound_exprs?.includes(target_str) ||
							left_decl.upper_bound_exprs?.some((u) => upper_implies(u, target_str))
						) {
							return true;
						}
					}
				}
				if (op.op === ">" || op.op === ">=") {
					if (left_decl?.lower_bound_exprs?.length && target_str) {
						if (left_decl.lower_bound_exprs.includes(target_str)) return true;
						if (left_decl.lower_bound_exprs.some((l) => lower_implies(l, target_str!))) return true;
					}
					// An INCLUSIVE lower bound `x >= E` proves a strict `x > T`
					// one step up: `>= E` implies `> T` iff `E >= T + 1`
					// (integers). This lets `if xs.length >= 2 { xs.at(1) }`
					// discharge `i < self.length` — the guard's fact sits in the
					// inclusive list (`1 < xs.length` ⟺ `xs.length > 1`).
					if (
						op.op === ">" &&
						left_decl?.lower_bound_inclusive_exprs?.length &&
						target_str &&
						left_decl.lower_bound_inclusive_exprs.some((l) =>
							inclusive_lower_implies_strict(l, target_str!),
						)
					) {
						return true;
					}
					if (op.op === ">=" && left_decl?.lower_bound_inclusive_exprs?.length && target_str) {
						if (left_decl.lower_bound_inclusive_exprs.includes(target_str)) return true;
					}
					// `lower_bound_expr` may be an inclusive bound, which can't prove
					// `>`; the lists above hold the strict ones.
					if (op.op === ">=" && right_str && right_str === left_decl?.lower_bound_expr) {
						return true;
					}
				}
			}

			// Symmetric case: literal OP variable/access (e.g. `0 < list.count`, or
			// `idx < list.count` where idx is a compile-time constant). The left
			// side is effectively a literal, so flip the operator and check the
			// right side's flow bound: `0 < list.count` ⟺ `list.count > 0`,
			// satisfied when `list.count` has a known lower bound of 0.
			const left_const =
				left_decl && typeof left_decl.const_value === "number"
					? String(left_decl.const_value)
					: left_decl &&
						  left_decl.range_lower !== undefined &&
						  left_decl.range_upper === left_decl.range_lower + 1
						? // A singleton range (`var int idx = 1` → [1, 2)) pins the
							// variable to one value — as good as a literal.
							String(left_decl.range_lower)
						: !left_decl
							? expr_to_string(op.left_value, status)
							: undefined;
			if (left_const !== undefined) {
				let right_var: string | undefined;
				if (op.right_value.node_type === "value") {
					right_var = (op.right_value as ValueNode).value;
				} else if (op.right_value.node_type === "access") {
					right_var = equal_path ?? expr_to_string(op.right_value, status);
				}
				if (right_var) {
					let rdecl = status.values.findLast((v) => v.name === right_var);
					if (!rdecl && right_var.includes(".")) {
						rdecl = path_owner(right_var, status, !!equal_path);
					}
					if (rdecl) {
						const flipped =
							op.op === "<" ? ">" : op.op === "<=" ? ">=" : op.op === ">" ? "<" : "<=";
						// Exact-length fact (`x.push(2)` tracking): the container's
						// length is known precisely, so the comparison is numeric.
						const left_num = Number(left_const);
						const left_num_is_int = Number.isInteger(left_num) ? left_num : undefined;
						// A DOTTED right side (`f.ships.length`) is a PATH fact: the
						// base variable's shared bound arrays cannot distinguish
						// WHICH field a bound constrains (apply_bounds stores both
						// the path entry and the base's arrays), so consulting them
						// for a path comparison leaks a sibling path's fact (e.g.
						// `if f.ships.length > 1` would bound `f` itself and prove
						// ANY `k < f.<field>.length`). Only the path's own entry
						// (below) and snapshot aliases of that path are consulted.
						const right_is_path = right_var.includes(".");
						// Reverse-alias: a guard on a length SNAPSHOT (`var n =
						// x.length; if n > 0`) records the fact on `n`, which
						// aliases the access path — consult the alias's bounds for
						// the path too.
						let alias_lower: string[] | undefined;
						let alias_lower_inclusive: string[] | undefined;
						if (right_var.includes(".")) {
							for (const v of status.values) {
								if (v.alias_of !== right_var) continue;
								if (v.lower_bound_exprs?.length)
									alias_lower = alias_lower
										? [...alias_lower, ...v.lower_bound_exprs]
										: v.lower_bound_exprs;
								if (v.lower_bound_inclusive_exprs?.length)
									alias_lower_inclusive = alias_lower_inclusive
										? [...alias_lower_inclusive, ...v.lower_bound_inclusive_exprs]
										: v.lower_bound_inclusive_exprs;
							}
						}
						if (flipped === "<" || flipped === "<=") {
							if (!right_is_path && rdecl.upper_bound_exprs?.includes(left_const)) return true;
							if (
								!right_is_path &&
								flipped === "<=" &&
								rdecl.upper_bound_inclusive_exprs?.includes(left_const)
							) {
								return true;
							}
							if (flipped === "<=" && !right_is_path && rdecl.upper_bound_expr === left_const)
								return true;
						} else {
							if (!right_is_path && rdecl.lower_bound_exprs?.includes(left_const)) return true;
							if (rdecl.lower_bound_exprs && alias_lower?.includes(left_const)) return true;
							if (flipped === ">=") {
								if (!right_is_path && rdecl.lower_bound_inclusive_exprs?.includes(left_const))
									return true;
								if (alias_lower_inclusive?.includes(left_const)) return true;
							} else {
								// strict `>`: an inclusive `>= E` with `E >= T + 1`
								// implies it; the alias's inclusive bounds likewise.
								if (
									!right_is_path &&
									rdecl.lower_bound_inclusive_exprs?.some((e) =>
										inclusive_lower_implies_strict(e, left_const),
									)
								)
									return true;
								if (
									alias_lower_inclusive?.some((e) => inclusive_lower_implies_strict(e, left_const))
								)
									return true;
								if (alias_lower?.includes(left_const)) return true;
							}
							if (flipped === ">=" && !right_is_path && rdecl.lower_bound_expr === left_const)
								return true;
						}
						// The path's OWN guard facts (`if f.ships.length > 1`
						// records into the base variable's path_bounds under the
						// full path key — apply_bounds' dotted-path precision).
						// Consulted here so `f.ships.at(0)`'s contract
						// (`0 < f.ships.length`) discharges against them, and a
						// symbolic guard (`f.ships.length > idx` + `at(idx)`)
						// matches by name. Sound because the modeled shrinking
						// mutators narrow these entries (apply_length_effects).
						if (right_var.includes(".")) {
							// `right_var` may be the ALIAS-RESOLVED path (expr_to_string
							// follows the synthetic self's alias: `self.length` →
							// "self.text.length"), while the synthetic self's map is
							// keyed self-relative ("self.length"). Try both spellings.
							let pb = rdecl.path_bounds?.get(right_var);
							if (!pb && rdecl.alias_of && right_var.startsWith(`${rdecl.alias_of}.`)) {
								pb = rdecl.path_bounds?.get(`self.${right_var.slice(rdecl.alias_of.length + 1)}`);
							}
							if (pb && flipped === ">") {
								let path_hit = false;
								if (left_num_is_int !== undefined) {
									if (
										pb.lower?.some((e) => /^-?\d+$/.test(e) && parseInt(e, 10) >= left_num_is_int)
									)
										path_hit = true;
									else if (
										pb.lower_inclusive?.some((e) => inclusive_lower_implies_strict(e, left_const))
									)
										path_hit = true;
								}
								if (!path_hit && pb.lower?.includes(left_const)) path_hit = true;
								if (!path_hit && pb.lower?.some((e) => lower_implies(e, left_const)))
									path_hit = true;
								if (path_hit) return true;
							} else if (pb && flipped === ">=") {
								if (pb.lower_inclusive?.includes(left_const)) return true;
								if (left_num_is_int !== undefined) {
									// exclusive `length > E` with E >= k - 1 proves `k <= length`
									if (
										pb.lower?.some(
											(e) => /^-?\d+$/.test(e) && parseInt(e, 10) >= left_num_is_int - 1,
										)
									)
										return true;
									if (
										pb.lower_inclusive?.some(
											(e) => /^-?\d+$/.test(e) && parseInt(e, 10) >= left_num_is_int,
										)
									)
										return true;
								}
							}
						}
					}
					// A plain-name LEFT (`idx < f.ships.length`) whose only fact is
					// the path's own guard (`f.ships.length > idx` — extract_bound
					// hands that bound to the PATH entry, not to idx): an exact
					// lower entry matching the name proves the comparison. Also
					// covers a literal left whose guard recorded the same literal
					// (sound redundancy with the numeric branches above).
					if (op.left_value.node_type === "value" && right_var?.includes(".")) {
						const left_name = (op.left_value as ValueNode).value;
						const path_decl = path_owner(right_var, status, !!equal_path);
						let path_pb = path_decl?.path_bounds?.get(right_var);
						if (!path_pb && path_decl?.alias_of && right_var.startsWith(`${path_decl.alias_of}.`)) {
							path_pb = path_decl.path_bounds?.get(
								`self.${right_var.slice(path_decl.alias_of.length + 1)}`,
							);
						}
						if (path_pb?.lower?.includes(left_name)) return true;
					}
				}
			}
			return undefined;
		};
		const flow_result = decide_by_flow();
		if (flow_result !== undefined) return flow_result;
		// With `hash.length == xs.length`, what is below one is below the other.
		if (op.right_value.node_type === "access") {
			const right_path = expr_to_string(op.right_value, status);
			for (const path of right_path ? equal_paths(right_path, status) : []) {
				if (decide_by_flow(path) === true) return true;
			}
		}

		// Literal < field access: `0 < self.values.cap` — resolve the field
		// access via the recorded buffer cap and evaluate numerically.
		const left_num = evaluate_numeric_or_bool(op.left_value, status);
		const right_num = evaluate_numeric_or_bool(op.right_value, status);
		if (typeof left_num === "number" && typeof right_num === "number") {
			switch (op.op) {
				case "<":
					return left_num < right_num;
				case "<=":
					return left_num <= right_num;
				case ">":
					return left_num > right_num;
				case ">=":
					return left_num >= right_num;
			}
		}
		if (num === false) return false;
	}

	if (op.op === "==" || op.op === "!=") {
		const [a, b] = [literal_text(op.left_value, status), literal_text(op.right_value, status)];
		// (Only a constraint's own entries compare: `"a" == "b"` in the code
		// is left for it to run. Escapes can spell one string two ways.)
		const is_given = [op.left_value, op.right_value].some((n) => given_text(n, status));
		if (is_given && a && b && (a === b || !`${a}${b}`.includes("\\"))) {
			return (a === b) === (op.op === "==");
		}
	}

	// Equality against a pinned value: `x == target` is provably satisfied
	// when x is pinned by matching inclusive bounds (`x <= target && x >=
	// target`). This is how a return contract `out == 0` propagated onto a
	// parameter (via collect_return_bounds → upper/lower_bound_inclusive_exprs)
	// verifies a downstream `i == 0` constraint — strict `<`/`>` bounds can't
	// express an exact value, only the inclusive pair can.
	if (op.op === "==" || op.op === "!=") {
		// (A path's facts are its own: the lists on `self` hold those of every
		// field, so `self.xs.length` can't be read off them.)
		const pinned_by = (var_name: string, target: string | undefined): boolean => {
			const decl = lookup(var_name);
			if (!decl || !target) return false;
			if (decl.name !== var_name) {
				const facts = decl.path_bounds?.get(var_name);
				return (
					!!facts?.upper_inclusive?.includes(target) && !!facts.lower_inclusive?.includes(target)
				);
			}
			return (
				!!decl.upper_bound_inclusive_exprs?.includes(target) &&
				!!decl.lower_bound_inclusive_exprs?.includes(target)
			);
		};

		const resolve_var = (n: import("../../nodes/BaseNode.ts").default): string | undefined => {
			if (n.node_type === "value") return (n as ValueNode).value;
			if (n.node_type === "access") return expr_to_string(n, status);
			return undefined;
		};
		const lookup = (var_name: string) => {
			let decl = status.values.findLast((v) => v.name === var_name);
			if (!decl && var_name.includes(".")) {
				decl = status.values.findLast((v) => v.name === var_name.split(".")[0]);
			}
			return decl;
		};

		const left_var = resolve_var(op.left_value);
		if (left_var && pinned_by(left_var, expr_to_string(op.right_value, status))) {
			return op.op === "==";
		}
		// Symmetric: literal/const on the left, variable on the right.
		const right_var = resolve_var(op.right_value);
		if (right_var && pinned_by(right_var, expr_to_string(op.left_value, status))) {
			return op.op === "==";
		}
		// `x != 0` on a NON-NULLABLE reference-typed value (a class instance, a
		// `Box<T>` wrapper, a trait handle) is true by construction: the type
		// system guarantees a constructed value — `Box<T>?` / `Class?` is the
		// nullable spelling, and the zero representation is only reachable
		// through it. Discharge the constraint from the declared type (e.g.
		// `HandleBuffer.store`'s `mv T val: val != 0` slot precondition, called
		// with a non-nullable box donor).
		if (op.op === "!=") {
			const nonnull_reference = (var_name: string | undefined): boolean => {
				if (!var_name) return false;
				const decl = lookup(var_name);
				const t = decl?.type;
				if (!t?.name || t.is_nullable || t.is_ref || t.is_view) return false;
				if (is_class_type(t.name, status)) return true;
				return !!status.traits.find((tr) => tr.name === t.name);
			};
			const zero_side = (var_name: string | undefined): boolean =>
				var_name === "0" || var_name === "null";
			if (
				(nonnull_reference(left_var) && zero_side(expr_to_string(op.right_value, status))) ||
				(nonnull_reference(right_var) && zero_side(expr_to_string(op.left_value, status)))
			) {
				return true;
			}
			// `n != 0` on an integer — the divisor contract on `/` and `%`:
			// discharge from a recorded non-zero guard fact (`if n != 0 { … }`,
			// a `while n != 0` body), or from numeric bounds that IMPLY
			// non-zero (`n > 0` ⇒ ≥ 1; `n >= 1`; `n < 0` ⇒ ≤ -1; `n <= -1`).
			// Bounds are consulted numerically only: a symbolic bound
			// ("list.length") proves a length non-negative, not an arbitrary
			// int non-zero, so it stays conservative (undefined).
			const is_int_zero = (s: string | undefined): boolean => s === "0";
			const nonzero_discharge = (var_name: string | undefined): boolean => {
				if (!var_name) return false;
				const decl = lookup(var_name);
				if (!decl) return false;
				// The guard fact itself: the var's own canonical path. Dotted
				// paths ("self.count") store on the base var keyed by path.
				if (decl.nonzero_exprs?.includes(var_name)) return true;
				// A field, or the parameter it is passed for, that is declared so.
				const path = decl.name === var_name ? decl.alias_of : var_name;
				if (path && /^\w+(\.\w+)+$/.test(path) && is_never_zero(path, status)) return true;
				const numeric = (e: string | undefined): number | undefined =>
					e !== undefined && /^-?\d+$/.test(e) ? parseInt(e, 10) : undefined;
				for (const l of decl.lower_bound_exprs ?? []) {
					const v = numeric(l);
					if (v !== undefined && v >= 0) return true;
				}
				for (const l of decl.lower_bound_inclusive_exprs ?? []) {
					const v = numeric(l);
					if (v !== undefined && v >= 1) return true;
				}
				for (const u of decl.upper_bound_exprs ?? []) {
					const v = numeric(u);
					if (v !== undefined && v <= 0) return true;
				}
				for (const u of decl.upper_bound_inclusive_exprs ?? []) {
					const v = numeric(u);
					if (v !== undefined && v <= -1) return true;
				}
				return false;
			};
			if (
				(left_var &&
					is_int_zero(expr_to_string(op.right_value, status)) &&
					nonzero_discharge(left_var)) ||
				(right_var &&
					is_int_zero(expr_to_string(op.left_value, status)) &&
					nonzero_discharge(right_var))
			) {
				return true;
			}
		}
	}

	// Two lengths (`b.length == a.length`): the same path on both sides, or
	// both inequalities known.
	if (
		op.op === "==" &&
		(op.left_value.node_type === "access" || op.right_value.node_type === "access")
	) {
		const path = expr_to_string(op.left_value, status);
		if (path && path === expr_to_string(op.right_value, status)) return true;
		const sides = (["<=", ">="] as const).map((o) =>
			evaluate_const_condition(
				new OperationNode(op.start, o, op.left_value, op.right_value, op.type),
				status,
			),
		);
		if (sides.includes(false)) return false;
		return sides.every((s) => s === true) ? true : undefined;
	}

	// Three-valued logic for && and ||: only need both sides resolved for true &&
	// true; a single false makes && false; a single true makes || true.
	// A provable off-by-one ("unsafe") on either side propagates out,
	// since an OOB-guarding constraint that's provably unsafe must reject.
	if (op.op === "&&" || op.op === "||") {
		const left = evaluate_const_condition(op.left_value, status);
		const right = evaluate_const_condition(op.right_value, status);
		if (op.op === "&&") {
			if (left === false || right === false) return false;
			if (left === "unsafe" || right === "unsafe") return "unsafe";
			if (left === true && right === true) return true;
			return undefined;
		} else {
			if (left === true || right === true) return true;
			if (left === false && right === false) return false;
			if (left === "unsafe" || right === "unsafe") return "unsafe";
			return undefined;
		}
	}

	// Check if left side is a variable with range bounds (from for-loop)
	if (op.left_value.node_type === "value") {
		const vn = op.left_value as ValueNode;
		const decl = status.values.findLast((v) => v.name === vn.value);
		if (decl && (decl.range_lower !== undefined || decl.range_upper !== undefined)) {
			const right_val = evaluate_numeric_or_bool(op.right_value, status);
			if (right_val !== undefined && typeof right_val === "number") {
				return evaluate_range_bound(decl, op.op, right_val);
			}
		}
	}

	const left = evaluate_numeric_or_bool(op.left_value, status);
	const right = evaluate_numeric_or_bool(op.right_value, status);

	if (left === undefined || right === undefined) return undefined;

	switch (op.op) {
		case "<":
			return (left as number) < (right as number);
		case ">":
			return (left as number) > (right as number);
		case "<=":
			return (left as number) <= (right as number);
		case ">=":
			return (left as number) >= (right as number);
		case "==":
			return left === right;
		case "!=":
			return left !== right;
		default:
			return undefined;
	}

	/**
	 * Evaluate a comparison using numeric intervals so offset accesses
	 * (`arr.at(i - 1)`) and constant-resolvable loop bounds verify.
	 *
	 * Decomposes the left operand into `v + c` (or bare `v`, c = 0) where `v`
	 * is a variable with a known numeric interval [vlo, vhi). The right side is
	 * resolved to a number (literal, const, or fixed array length). Returns
	 * `true`/`false`/`undefined`/`"unsafe"`. Off-by-one: a strict upper bound
	 * (`v + c < len`) is "unsafe" when `max(v) + c == len` (the access can
	 * read/write one past the end). Returns undefined when either side can't
	 * be resolved numerically (falls back to the string-based flow logic).
	 */
	function evaluate_numeric_comparison(
		op: OperationNode,
		status: CheckStatus,
	): boolean | undefined | "unsafe" {
		// Decompose left into (variable, offset)
		let var_name: string | undefined;
		let offset = 0;
		const left = op.left_value;
		// What the offset is added to.
		let base: BaseNode = left;
		if (left.node_type === "value") {
			var_name = (left as ValueNode).value;
		} else if (left.node_type === "op") {
			const lop = left as OperationNode;
			if (lop.op === "+" || lop.op === "-") {
				const lc = int_literal_node(lop.left_value);
				const rc = int_literal_node(lop.right_value);
				if (lc !== undefined && lop.right_value.node_type === "value") {
					if (lop.op === "-") return compare_subtraction(lc, lop.right_value, op, status);
					var_name = (lop.right_value as ValueNode).value;
					base = lop.right_value;
					offset = lc;
				} else if (rc !== undefined && lop.left_value.node_type === "value") {
					var_name = (lop.left_value as ValueNode).value;
					base = lop.left_value;
					offset = lop.op === "+" ? rc : -rc;
				}
			}
		} else if (left.node_type === "access") {
			var_name = expr_to_string(left, status);
		}
		if (!var_name) return undefined;
		let vdecl = status.values.findLast((v) => v.name === var_name);
		// Dotted left (`ships.length > 0`): the interval machinery resolves the
		// PATH (numeric_interval consults the path's exact facts), so fall
		// back to the base declaration — this is what lets a param contract
		// like `ships.length > 0` verify at the call site against the caller's
		// exact length.
		if (!vdecl && var_name.includes(".")) {
			vdecl = status.values.findLast((v) => v.name === var_name.split(".")[0]);
		}
		if (!vdecl) return undefined;

		// Resolve the variable's interval, allowing PARTIAL (half-open) ranges:
		// a `>`/`>=` comparison only needs range_lower, a `<`/`<=` comparison
		// only needs range_upper. Fill whichever half is missing from
		// numeric_interval (which itself requires a complete interval).
		let vlo: number | undefined = vdecl.range_lower;
		let vhi: number | undefined = vdecl.range_upper;
		if (vlo === undefined || vhi === undefined) {
			const ni =
				vdecl.range_lower !== undefined && vdecl.range_upper !== undefined
					? { lower: vdecl.range_lower, upper: vdecl.range_upper }
					: numeric_interval(base, status);
			if (ni) {
				if (vlo === undefined) vlo = ni.lower;
				if (vhi === undefined) vhi = ni.upper;
			}
		}

		// An infinite end is an open one (a loop-assigned counter's
		// `[start, Infinity)` after `forget_loop_assigned_bounds`): it says
		// nothing about the largest value, so it decides nothing.
		if (vhi === Infinity) vhi = undefined;
		if (vlo === -Infinity) vlo = undefined;

		// Resolve the right side to a number.
		const rint = numeric_interval(op.right_value, status);

		const need_upper = op.op === "<" || op.op === "<=";
		const have_left = need_upper ? vhi !== undefined : vlo !== undefined;

		// `i < q` with `q <= 16` (a clamp) keeps `i` below 16. It only proves:
		// the largest value may never be reached, so it can't disprove.
		if (need_upper && rint && vdecl.name === var_name) {
			const ceiling = literal_ceiling(vdecl, status);
			if (ceiling !== undefined) {
				const largest = ceiling + offset;
				if (op.op === "<" ? largest < rint.lower : largest <= rint.lower) return true;
			}
		}

		const related = compare_through_alias(op, vdecl, var_name, offset, status);
		if (related === true || !have_left || !rint) return related;

		// When the right side is itself an interval (e.g. `arr.length` on a
		// fixed array → [len, len+1)), use its lower bound as the concrete value.
		// Above, the left has to clear the largest value the right may have.
		const r = rint.lower;
		const r_max = rint.upper - 1;

		// max/min of (v + offset)
		const max_v = vhi! - 1 + offset;
		const min_v = vlo! + offset;

		// It may hold for some values of a range on the right, and not for others.
		const is_doubtful = only_certain || r_max > r;

		switch (op.op) {
			case "<":
				// v + c < r  ⟺  max(v + c) < r  (strict)
				if (max_v < r) return true;
				if (max_v === r) return "unsafe";
				return is_doubtful && !(min_v >= r_max) ? undefined : false;
			case "<=":
				if (max_v <= r) return true;
				return undefined;
			case ">":
				if (min_v > r_max) return true;
				return undefined;
			case ">=":
				if (min_v >= r_max) return true;
				if (min_v >= r) return undefined;
				return is_doubtful && !(max_v < r) ? undefined : false;
			default:
				return undefined;
		}
	}

	/** A comparison of a value with itself moved by a constant, or undefined. */
	function compare_through_alias(
		op: OperationNode,
		vdecl: StackValue,
		var_name: string,
		offset: number,
		status: CheckStatus,
	): boolean | undefined {
		// Alias-through-arithmetic: when the left variable and the right
		// expression refer to the same runtime value (one aliases the
		// other, possibly through a ±c offset), the comparison reduces to
		// `E + left_off OP E + right_off`, determined entirely by the
		// offset difference. This proves e.g.
		//   n - 1 < list.length   (n aliases list.length)
		//   i < self.length       (i is a param bound to n-1, alias_of carries the shift)
		const right_str = expr_to_string(op.right_value, status);
		if (right_str) {
			// Left identity: the variable's alias_of (e.g. "list.length"
			// or "list.length - 1" for a shifted argument) plus the
			// decomposed arithmetic offset from the comparison's left side.
			const la = vdecl.alias_of ? parse_offset_expr(vdecl.alias_of) : undefined;
			const left_base = la ? la.base : var_name;
			const left_off = (la ? la.offset : 0) + offset;
			// Right identity: follow its variable's alias too — but only
			// when the resolved string doesn't already incorporate it.
			// expr_to_string resolves one alias level while building the
			// path, so `self.length` against receiver `self.text` arrives
			// as "self.text.length" with `self` still aliasing
			// "self.text": following again would de-resolve to
			// "self.text" and miss the identity. The startsWith check
			// detects the incorporated case (a chained bare-variable
			// alias like `n` → `m` → `list.length` never prefix-matches,
			// so it still follows).
			const right_base_name = right_str.split(".")[0];
			const rdecl = status.values.findLast((v) => v.name === right_base_name);
			const ra = rdecl?.alias_of ? parse_offset_expr(rdecl.alias_of) : undefined;
			const right_base =
				ra && !(right_str === ra.base || (ra.offset === 0 && right_str.startsWith(ra.base + ".")))
					? ra.base
					: right_str;
			const right_off = ra ? ra.offset : 0;
			if (left_base === right_base) {
				const d = left_off - right_off;
				switch (op.op) {
					case "<":
						return d < 0;
					case "<=":
						return d <= 0;
					case ">":
						return d > 0;
					case ">=":
						return d >= 0;
				}
			}
		}
		return undefined;
	}

	/** `c - v OP right`, from the range of `v`. */
	function compare_subtraction(
		c: number,
		v: BaseNode,
		op: OperationNode,
		status: CheckStatus,
	): boolean | undefined {
		const right = numeric_interval(op.right_value, status);
		const decl = status.values.findLast((d) => d.name === (v as ValueNode).value);
		if (!right || !decl) return undefined;
		// The right side may itself be a range (`n` in `5 - i > n`): the comparison
		// has to hold for its worst value, and fails only if there is just one.
		const worst = op.op[0] === "<" ? right.lower : right.upper - 1;
		const holds = evaluate_range_bound(subtracted_range(c, decl), op.op, worst);
		return holds === false && right.upper - right.lower > 1 ? undefined : holds;
	}

	function int_literal_node(node: import("../../nodes/BaseNode.ts").default): number | undefined {
		if (node.node_type === "value") {
			const vn = node as ValueNode;
			if (/^[+-]?\d+$/.test(vn.value)) return parseInt(vn.value, 10);
		}
		return undefined;
	}

	/**
	 * Evaluate a comparison against a variable with range bounds (from a for-loop).
	 * The range is [range_lower, range_upper) — lower inclusive, upper exclusive.
	 */
	function evaluate_range_bound(
		decl: { range_lower?: number; range_upper?: number },
		op: string,
		right_val: number,
	): boolean | undefined {
		// Decide only when the whole range agrees: true when every value in
		// it satisfies the comparison, false when none does, otherwise
		// unknown. A lower bound alone can prove `>`/`>=` true or `<`/`<=`
		// false, and an upper bound the reverse.
		const lo = decl.range_lower;
		const hi = decl.range_upper;
		switch (op) {
			case ">=":
				if (lo !== undefined && lo >= right_val) return true;
				if (hi !== undefined && hi <= right_val) return false;
				return undefined;
			case "<":
				// i < X: since i < range_upper (exclusive), need range_upper <= X
				if (hi !== undefined && hi <= right_val) return true;
				if (lo !== undefined && lo >= right_val) return false;
				return undefined;
			case ">":
				if (lo !== undefined && lo > right_val) return true;
				if (hi !== undefined && hi - 1 <= right_val) return false;
				return undefined;
			case "<=":
				// i <= X: max value is range_upper - 1, need range_upper - 1 <= X
				if (hi !== undefined && hi - 1 <= right_val) return true;
				if (lo !== undefined && lo > right_val) return false;
				return undefined;
			case "==":
			case "!=": {
				// Equal only when the range is that one value; unequal when the
				// value lies outside the range.
				let equal: boolean | undefined;
				if ((lo !== undefined && right_val < lo) || (hi !== undefined && right_val >= hi)) {
					equal = false;
				} else if (lo !== undefined && hi !== undefined && lo === hi - 1) {
					equal = lo === right_val;
				}
				if (equal === undefined) return undefined;
				return op === "==" ? equal : !equal;
			}
			default:
				return undefined;
		}
	}
}

/** Whether the known limits of the value being checked prove a comparison. */
function limits_prove(
	{ op, left_value, right_value }: OperationNode,
	status: CheckStatus,
): boolean {
	const entry = (node: BaseNode) =>
		node.node_type === "value"
			? status.values.findLast((v) => v.name === (node as ValueNode).value)
			: undefined;
	const limits = (node: BaseNode) => {
		if (node.node_type !== "access") return entry(node)?.known_limits;
		const { target, access } = node as AccessNode;
		const is_length =
			access.node_type === "access_field" && (access as AccessFieldNode).name === "length";
		return is_length ? entry(target)?.known_length : undefined;
	};
	const [left, right] = [limits(left_value), limits(right_value)];
	if (!left && !right) return false;
	const ends = (known: typeof left, node: BaseNode) => {
		if (known) return known;
		return limits_of(node, status);
	};
	const [a, b] = [ends(left, left_value), ends(right, right_value)];
	if (op === "<" || op === "<=") {
		return a?.upper !== undefined && b?.lower !== undefined && compare(a.upper, op, b.lower);
	}
	if (op !== ">" && op !== ">=") return false;
	return a?.lower !== undefined && b?.upper !== undefined && compare(a.lower, op, b.upper);
}

/**
 * A float against a number. The rules for integers don't hold here: `x > 3`
 * doesn't make `x` at least 4, nor `x < 5` at most 4.
 */
function compare_float(op: OperationNode, status: CheckStatus): boolean | undefined | "not float" {
	const flipped = is_number(op.left_value);
	const [side, other] = flipped ? [op.right_value, op.left_value] : [op.left_value, op.right_value];
	if (!is_number(other)) return "not float";
	const path =
		side.node_type === "value" ? (side as ValueNode).value : expr_to_string(side, status);
	if (!path) return "not float";
	const entry = status.values.findLast((v) => v.name === path);
	const type = entry?.type ?? (path.includes(".") ? field_at_path(path, status)?.type : undefined);
	if (!type || type.is_array || !ALL_FLOAT_TYPES.includes(type.name)) return "not float";

	const FLIP = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" } as const;
	const is = op.op as keyof typeof FLIP;
	const wanted = {
		op: flipped ? FLIP[is] : is,
		limit: Number((other as ValueNode).value),
		of_length: false,
	};
	if (typeof entry?.const_value === "number") {
		return compare(entry.const_value, wanted.op, wanted.limit);
	}
	const facts = entry ?? status.values.findLast((v) => v.name === path.split(".")[0]);
	const of_path = entry ? undefined : facts?.path_bounds?.get(path);
	const known = ([kind, exprs]: [keyof typeof FLIP, string[] | undefined]) =>
		(exprs ?? [])
			.filter((e) => /^[+-]?\d+(\.\d+)?$/.test(e))
			.map((e) => ({ op: kind, limit: Number(e), of_length: false }));
	const terms = (
		[
			["<", entry ? entry.upper_bound_exprs : of_path?.upper],
			["<=", entry ? entry.upper_bound_inclusive_exprs : of_path?.upper_inclusive],
			[">", entry ? entry.lower_bound_exprs : of_path?.lower],
			[">=", entry ? entry.lower_bound_inclusive_exprs : of_path?.lower_inclusive],
		] as [keyof typeof FLIP, string[] | undefined][]
	).flatMap(known);
	terms.push(...(declared_terms(side, status) as typeof terms).filter((t) => !t.of_length));
	return terms.some((t) => implies(t, wanted)) ? true : undefined;
}

function is_number(node: BaseNode): boolean {
	return node.node_type === "value" && /^[+-]?\d+(\.\d+)?$/.test((node as ValueNode).value);
}

/**
 * Evaluate a node to a compile-time constant value.
 */
export function evaluate_numeric_or_bool(
	node: import("../../nodes/BaseNode.ts").default,
	status: CheckStatus,
): number | boolean | string | undefined {
	if (node.node_type === "value") {
		const vn = node as ValueNode;
		if (vn.value === "true") return true;
		if (vn.value === "false") return false;
		if (/^[+-]?\d+$/.test(vn.value)) return parseInt(vn.value, 10);
		if (/^[+-]?\d+\.\d+$/.test(vn.value)) return parseFloat(vn.value);
		if (is_int_literal(vn.value)) return parse_int_literal(vn.value);

		// Look up const variable
		const decl = status.values.findLast((v) => v.name === vn.value);
		return decl?.const_value;
	}

	// Handle property access, e.g. source.length on an array
	if (node.node_type === "access") {
		const access = node as AccessNode;
		if (access.access.node_type === "access_field") {
			const field = access.access as AccessFieldNode;
			if (field.name === "length") {
				// Evaluate the target and check if it's an array with a known length
				const target = evaluate_numeric_or_bool(access.target, status);
				if (target !== undefined) return target;
				// Look up the type to find array length
				if (access.target.node_type === "value") {
					const vn = access.target as ValueNode;
					const decl = status.values.findLast((v) => v.name === vn.value);
					if (decl?.type?.length) {
						const len_node = decl.type.length as ValueNode;
						const len = parseInt(len_node.value, 10);
						if (!isNaN(len)) return len;
					}
				}
			}
			if (field.name === "cap") {
				// Resolve `X.cap` to the minimum known capacity from recent
				// grow/alloc calls. Look up by the *target* path (e.g. "buf"),
				// not "buf.cap", since record_buffer_cap stores by buffer path.
				const target_path = expr_to_string(access.target, status);
				if (target_path) {
					const cap = lookup_buffer_cap(target_path, status);
					if (cap !== undefined) return cap;
					// Fallback: inside struct methods, buffer caps are recorded under
					// the callee's "self.X" path, but the constraint evaluator resolves
					// via the caller's alias (e.g. "list.X"). Try "self.X" as fallback.
					if (target_path.includes(".")) {
						const dot_idx = target_path.indexOf(".");
						const fallback = "self" + target_path.slice(dot_idx);
						if (fallback !== target_path) {
							const cap2 = lookup_buffer_cap(fallback, status);
							if (cap2 !== undefined) return cap2;
						}
					}
				}
			}
		}
	}

	// Handle nested operations (e.g. i >= 0 inside x && y)
	if (node.node_type === "op") {
		const op_node = node as OperationNode;
		// Arithmetic operations: resolve to a numeric value
		if (op_node.op === "+" || op_node.op === "-" || op_node.op === "*" || op_node.op === "/") {
			const left = evaluate_numeric_or_bool(op_node.left_value, status);
			const right = evaluate_numeric_or_bool(op_node.right_value, status);
			if (typeof left === "number" && typeof right === "number") {
				if (op_node.op === "/") {
					if (right === 0) return undefined;
					const is_float = [op_node, op_node.left_value, op_node.right_value].some((n) =>
						ALL_FLOAT_TYPES.includes(type_from_value_node(n, status)?.name ?? ""),
					);
					return is_float ? left / right : Math.trunc(left / right);
				}
				const { op: sign } = op_node;
				const result = sign === "+" ? left + right : sign === "-" ? left - right : left * right;
				return result_fits(result, op_node.left_value, op_node.right_value, status)
					? result
					: undefined;
			}
			return undefined;
		}
		return evaluate_const_condition(op_node, status);
	}

	return undefined;
}

function given_text(node: BaseNode, status: CheckStatus): string | undefined {
	if (node.node_type !== "value") return undefined;
	return status.values.findLast((v) => v.name === (node as ValueNode).value)?.literal_text;
}

/** The string, char or enum case that `node` is, as text, when it's a constant. */
export function literal_text(node: BaseNode, status: CheckStatus): string | undefined {
	const is_text = (text: string | undefined) => !!text && /^["']/.test(text);
	if (node.node_type === "value") {
		const { value, is_enum_shorthand } = node as ValueNode;
		if (is_enum_shorthand) return value;
		if (is_text(value)) return value.includes("\\{") ? undefined : value;
		const literal = status.values.findLast((v) => v.name === value)?.literal;
		return given_text(node, status) ?? (is_text(literal) ? literal : undefined);
	}
	if (node.node_type !== "access") return undefined;
	const { target, access } = node as AccessNode;
	if (target.node_type !== "value" || access.node_type !== "access_field") return undefined;
	const owner = (target as ValueNode).value;
	const is_enum = status.enums.some((e) => e.name === owner);
	return is_enum ? `${owner}_${(access as AccessFieldNode).name}` : undefined;
}

/**
 * Does `node` read a field that is declared to be >= 0, as a container's length is?
 *
 * Handles three forms:
 *   - A direct field/method access (`xs.length`, `buf.cap`, `list.count()`).
 *   - A bare variable that aliases such an access via `alias_of` (e.g. the
 *     parameter `count` after `Array.with(0, xs.length)` propagates
 *     `count.alias_of = "xs.length"`).
 *   - A bare variable whose `alias_of` carries a constant offset
 *     (`n.alias_of = "list.length - 1"` is NOT non-negative, but
 *     `n.alias_of = "list.length + 0"` is — only a non-negative offset
 *     preserves the non-negativity).
 */
function is_nonnegative_access(
	node: import("../../nodes/BaseNode.ts").default,
	status: CheckStatus,
): boolean {
	if (node.node_type === "value") {
		const vn = node as ValueNode;
		const decl = status.values.findLast((v) => v.name === vn.value);
		if (decl?.alias_of) {
			// Strip a trailing `± c` offset; the access is non-negative only
			// when the offset is `+ c` or absent (a `- c` could go negative).
			// The path must be dotted (a genuine container access like
			// `xs.length`): a bare name ending in a length-like word (e.g. a
			// plain variable literally named `length`, possibly negative)
			// proves nothing.
			const m = decl.alias_of.match(/^(\w+(?:\.\w+)*)\s*([+-]\s*\d+)?$/);
			if (m) {
				const field_path = m[1];
				const offset_str = m[2];
				if (!field_path.includes(".")) return false;
				if (is_never_negative(field_path, status)) {
					if (!offset_str) return true;
					const off = parseInt(offset_str.replace(/\s+/g, ""), 10);
					return off >= 0;
				}
			}
		}
		return false;
	}
	if (node.node_type !== "access") return false;
	const access = node as AccessNode;
	if (access.access.node_type !== "access_field") return false;
	const path = expr_to_string(access, status);
	if (path?.includes(".")) return is_never_negative(path, status);
	const type = type_from_value_node(access.target, status);
	const { name } = access.access as AccessFieldNode;
	return (range_of_field(type, [name], status).lower ?? -1) >= 0;
}

/** Does `node` evaluate to the compile-time integer 0 (literal or const)? */
function is_zero(node: import("../../nodes/BaseNode.ts").default, status: CheckStatus): boolean {
	const value = evaluate_numeric_or_bool(node, status);
	return typeof value === "number" && value === 0;
}
