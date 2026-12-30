import { mono_type_name } from "../../build_common/mono_name.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import { is_float_type, is_int_type, is_scalar_type } from "../../built_in_types.ts";
import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type AssignmentNode from "../../nodes/AssignmentNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import { clone_type } from "../../nodes/clone_node.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import OperationNode from "../../nodes/OperationNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import type { PathBounds } from "../StackValue.ts";
import { add_declared_facts, limits_of } from "./declared_facts.ts";
import { enumerable_shape_of } from "./enumerable.ts";
import evaluate_const_condition from "./evaluate_const_condition.ts";
import proves_linearly, { proved_bounds } from "./linear_proof.ts";
import {
	highest,
	lowest,
	value_range,
	MAX_STEP,
	offset_stays_in_range,
	parse_bound,
	starts_counter,
	stays_in_range,
	subtracted_range,
} from "./overflow.ts";
import type_from_value_node from "./type_from_value_node.ts";

// Container fields whose values are always >= 0. Mirrors the same set in
// evaluate_const_condition.ts (kept duplicated to avoid a circular import).

/**
 * Snapshot of the flow-sensitive bound fields on a StackValue, captured
 * BEFORE the variable is reassigned (and its bounds cleared). Used by
 * `track_assignment_bounds` so `i = i + N` can still see `i`'s prior
 * bounds (e.g. `i >= 0`) when computing the shifted bound `i >= N`.
 */
export type BoundsSnapshot = {
	range_lower?: number;
	range_upper?: number;
	upper_bound_exprs?: string[];
	lower_bound_exprs?: string[];
	upper_bound_inclusive_exprs?: string[];
	lower_bound_inclusive_exprs?: string[];
	nonzero_exprs?: string[];
	disjoint_with?: Set<string>;
	is_counter?: boolean;
	type?: Type;
};

/**
 * Capture a snapshot of `name`'s bounds from `status.values`. Returns
 * undefined when the variable doesn't exist. The snapshot is a shallow copy
 * of the bound fields — sufficient because the fields are always replaced
 * (not mutated in place) when cleared.
 */
export function snapshot_bounds(name: string, status: CheckStatus): BoundsSnapshot | undefined {
	const decl = status.values.findLast((v) => v.name === name);
	if (!decl) return undefined;
	return {
		range_lower: decl.range_lower,
		range_upper: decl.range_upper,
		upper_bound_exprs: decl.upper_bound_exprs?.slice(),
		lower_bound_exprs: decl.lower_bound_exprs?.slice(),
		upper_bound_inclusive_exprs: decl.upper_bound_inclusive_exprs?.slice(),
		lower_bound_inclusive_exprs: decl.lower_bound_inclusive_exprs?.slice(),
		nonzero_exprs: decl.nonzero_exprs?.slice(),
		disjoint_with: decl.disjoint_with ? new Set(decl.disjoint_with) : undefined,
		is_counter: decl.is_counter,
		type: decl.type,
	};
}

/**
 * Snapshot of EVERY flow-bound field on EVERY value, keyed by StackValue
 * object identity. Used to make condition-position bound application
 * transient: bounds established by earlier `&&` operands (or the negation
 * of earlier `||` operands) are valid only while evaluating the remaining
 * operands of that same expression, so they are applied before checking the
 * right operand and restored afterwards.
 */
type FullBoundsSnapshot = BoundsSnapshot & {
	upper_bound_expr?: string;
	lower_bound_expr?: string;
	alias_of?: string;
	path_bounds?: Map<string, PathBounds>;
};

export function snapshot_all_bounds(status: CheckStatus): Map<object, FullBoundsSnapshot> {
	const snap = new Map<object, FullBoundsSnapshot>();
	for (const v of status.values) {
		snap.set(v, {
			range_lower: v.range_lower,
			range_upper: v.range_upper,
			upper_bound_exprs: v.upper_bound_exprs?.slice(),
			lower_bound_exprs: v.lower_bound_exprs?.slice(),
			upper_bound_inclusive_exprs: v.upper_bound_inclusive_exprs?.slice(),
			lower_bound_inclusive_exprs: v.lower_bound_inclusive_exprs?.slice(),
			nonzero_exprs: v.nonzero_exprs?.slice(),
			disjoint_with: v.disjoint_with ? new Set(v.disjoint_with) : undefined,
			upper_bound_expr: v.upper_bound_expr,
			lower_bound_expr: v.lower_bound_expr,
			alias_of: v.alias_of,
			path_bounds: v.path_bounds
				? new Map([...v.path_bounds].map(([k, e]) => [k, { ...e }]))
				: undefined,
		});
	}
	return snap;
}

export function restore_all_bounds(status: CheckStatus, snap: Map<object, FullBoundsSnapshot>) {
	for (const v of status.values) {
		const s = snap.get(v);
		if (!s) continue;
		v.range_lower = s.range_lower;
		v.range_upper = s.range_upper;
		v.upper_bound_exprs = s.upper_bound_exprs;
		v.lower_bound_exprs = s.lower_bound_exprs;
		v.upper_bound_inclusive_exprs = s.upper_bound_inclusive_exprs;
		v.lower_bound_inclusive_exprs = s.lower_bound_inclusive_exprs;
		v.nonzero_exprs = s.nonzero_exprs;
		v.disjoint_with = s.disjoint_with;
		v.upper_bound_expr = s.upper_bound_expr;
		v.lower_bound_expr = s.lower_bound_expr;
		v.alias_of = s.alias_of;
		v.path_bounds = s.path_bounds;
	}
}

/**
 * Serialize an AST expression to a canonical string for comparison.
 * E.g. `list.length` → "list.length", `self.length` → resolves alias to actual var.
 */
export function expr_to_string(node: BaseNode, status?: CheckStatus): string | undefined {
	if (node.node_type === "value") {
		const vn = node as ValueNode;
		if (status) {
			const decl = status.values.findLast((v) => v.name === vn.value);
			if (decl?.alias_of) return decl.alias_of;
		}
		return vn.value;
	}
	if (node.node_type === "access") {
		const access = node as AccessNode;
		if (access.access.node_type === "access_field") {
			const target = expr_to_string(access.target, status);
			const field = (access.access as AccessFieldNode).name;
			if (target) return `${target}.${field}`;
		} else if (access.access.node_type === "access_func") {
			// A no-argument method whose `out` contract says it returns one of
			// the receiver's fields (`length = (self, out int: out ==
			// self.count)`): the call reads that field path (`ll.length()` →
			// `ll.count`), so guards and loop bounds over it meet the facts on
			// the field.
			const target = expr_to_string(access.target, status);
			const field = status ? returned_field_of(access, status) : undefined;
			if (target && field) return `${target}.${field}`;
		}
	}
	if (node.node_type === "op") {
		// `path ± int-literal` (`a.cap - 1`, `n + 2`) and `path ± var`
		// (`n - d`): offset forms the bound machinery already parses
		// (shift_offset_expr / parse_offset_expr), so a loop bound like
		// `while i < a.cap - 1` records the fact `i < a.cap - 1` and a
		// shifted argument (`load(i + 1)`) folds its stored bound back to
		// `a.cap`. Deeper arithmetic (both sides non-leaf) stays
		// unrenderable.
		const op = node as OperationNode;
		if (op.op === "+" || op.op === "-") {
			const l = op.left_value ? expr_to_string(op.left_value, status) : undefined;
			const r = op.right_value ? expr_to_string(op.right_value, status) : undefined;
			if (l && r && !/^[+-]?\d+$/.test(l)) {
				if (/^[+-]?\d+$/.test(r)) return `${l} ${op.op} ${r}`;
				if (/^[A-Za-z_]\w*(\.\w+)*$/.test(r)) return `${l} ${op.op} ${r}`;
			}
		}
	}
	return undefined;
}

/** The two sides of `op` differ: if one is known to be at most the other, it is less. */
export function tighten_unequal(op: OperationNode, status: CheckStatus): void {
	const { start, left_value, right_value, type } = op;
	const is_zero = (node: BaseNode) =>
		node.node_type === "value" && /^[+-]?0+$/.test((node as ValueNode).value);
	// (Those have a fact of their own.)
	if (is_zero(left_value) || is_zero(right_value)) return;
	for (const [less, more] of [
		[left_value, right_value],
		[right_value, left_value],
	]) {
		if (!proves_linearly(new OperationNode(start, "<=", less, more, type), status)) continue;
		// A bound is kept on the entry of the side it was recorded from.
		apply_bounds(new OperationNode(start, "<", less, more, type), status);
		apply_bounds(new OperationNode(start, ">", more, less, type), status);
		return;
	}
}

/**
 * Extract flow-sensitive bounds from a comparison condition.
 * E.g. `j < list.length` → { var: "j", op: "<", expr: "list.length" }
 * Returns undefined if the condition isn't a simple var-vs-expr comparison.
 */
export function extract_bound(
	condition: BaseNode,
	status?: CheckStatus,
): { var_name: string; op: string; expr: string } | undefined {
	if (condition.node_type !== "op") return undefined;
	const op = condition as OperationNode;

	if (op.op !== "<" && op.op !== "<=" && op.op !== ">" && op.op !== ">=") return undefined;
	// `i < n - 1` says `i` is below `n` only if `n - 1` didn't wrap.
	if (status && !offset_stays_in_range(op.right_value, status)) return undefined;
	if (status && !offset_stays_in_range(op.left_value, status)) return undefined;

	// Arithmetic-left comparisons (e.g. `i + 5 < len`) are handled by
	// apply_shifted_bound, which shifts the bound onto the bare variable `i`.
	// Returning undefined here lets apply_bounds fall through to that path.
	if (op.left_value.node_type === "op") {
		const lop = op.left_value as OperationNode;
		if (lop.op === "+" || lop.op === "-") {
			const is_const = (n: BaseNode) =>
				n.node_type === "value" && /^[+-]?\d+$/.test((n as ValueNode).value);
			if (is_const(lop.left_value) || is_const(lop.right_value)) return undefined;
		}
	}

	// Try var/access OP expr (e.g. j < list.length, self.length < self.items.cap)
	// A pure-int-literal left (`0 < f.ships.length`) is NOT a fact about "0"
	// — it bounds the PATH: fall through to the flipped form so the guard
	// records on the access side.
	const left_is_int_literal =
		op.left_value.node_type === "value" && /^[+-]?\d+$/.test((op.left_value as ValueNode).value);
	if (
		!left_is_int_literal &&
		(op.left_value.node_type === "value" || op.left_value.node_type === "access")
	) {
		const var_name =
			op.left_value.node_type === "value"
				? (op.left_value as ValueNode).value
				: expr_to_string(op.left_value, status);
		const expr = expr_to_string(op.right_value, status) ?? product_text(op.right_value, status);
		if (var_name && expr) return { var_name, op: op.op, expr };
	}

	// Try expr OP var (e.g. list.length > j → j < list.length)
	if (op.right_value.node_type === "value") {
		const var_name = (op.right_value as ValueNode).value;
		const expr = expr_to_string(op.left_value, status);
		if (expr) {
			// Flip the operator
			const flipped = flip_comparison(op.op);
			return { var_name, op: flipped, expr };
		}
	}

	// The same for a product (`w * h <= px.length`), whatever is on the other side.
	const product = product_text(op.left_value, status);
	const bounded = product && expr_to_string(op.right_value, status);
	if (bounded && /^[A-Za-z_]\w*(\.\w+)*$/.test(bounded)) {
		return { var_name: bounded, op: flip_comparison(op.op), expr: product };
	}

	// Literal OP access (`0 < f.ships.length`): the access is the bounded
	// path — flip onto it (`f.ships.length > 0`), same as the var case above.
	if (left_is_int_literal && op.right_value.node_type === "access") {
		const var_name = expr_to_string(op.right_value, status);
		const expr = expr_to_string(op.left_value, status);
		if (var_name && expr) {
			const flipped = flip_comparison(op.op);
			return { var_name, op: flipped, expr };
		}
	}

	return undefined;
}

function flip_comparison(op: string): "<" | "<=" | ">" | ">=" {
	return op === "<" ? ">" : op === "<=" ? ">=" : op === ">" ? "<" : "<=";
}

/**
 * `w * h` as a bound's text, if neither the numbers' types nor what is known of
 * them let it wrap: a product that may have is no bound at all. (Only
 * linear_proof.ts reads these.)
 */
export function product_text(node: BaseNode, status?: CheckStatus): string | undefined {
	while (node.node_type === "grouped") node = (node as unknown as { value: BaseNode }).value;
	if (!status || node.node_type !== "op") return undefined;
	const { op, left_value, right_value } = node as OperationNode;
	if (op !== "*" || highest(node, status) === undefined) return undefined;
	const factors = [left_value, right_value].map((n) => expr_to_string(n, status));
	const are_plain = factors.every((f) => f && /^(\d+|[A-Za-z_]\w*(\.\w+)*)$/.test(f));
	return are_plain ? factors.join(" * ") : undefined;
}

/**
 * Extract a `target.length == literal` (or `literal == target.length`)
 * equality guard. Returns the base variable name and the literal value, so
 * the caller can record it as an exact path fact for `numeric_interval`
 * to consult. Returns undefined for anything else.
 */
function extract_equality_length(
	condition: BaseNode,
	status: CheckStatus,
): { target: string; field: string; value: number } | undefined {
	if (condition.node_type !== "op") return undefined;
	const op = condition as OperationNode;
	if (op.op !== "==") return undefined;

	for (const [left, right] of [
		[op.left_value, op.right_value],
		[op.right_value, op.left_value],
	]) {
		if (left.node_type !== "access") continue;
		const access = left as AccessNode;
		if (access.access.node_type !== "access_field") continue;
		const length_field = (access.access as AccessFieldNode).name;
		// `cap` joins the family: Buffer capacity equality (`zi.cap == 8`)
		// pins the exact cap so a literal-bound loop (`while l < 8`)
		// discharges Buffer index contracts against it (numeric_interval's
		// literal-vs-pinned-length composition).
		if (length_field !== "length" && length_field !== "count" && length_field !== "cap") continue;
		const target = access_path_string(access.target);
		if (!target) continue;
		if (right.node_type !== "value") continue;
		if (!/^[+-]?\d+$/.test((right as ValueNode).value)) continue;
		const value = parseInt((right as ValueNode).value, 10);
		// Only record when the base variable actually exists — otherwise we'd
		// invent facts about unknown identifiers.
		if (!status.values.some((v) => v.name === target.split(".")[0])) continue;
		return { target, field: length_field, value };
	}
	return undefined;
}

/**
 * A guard over a sum of two names against a limit (`base + words <= v.length`,
 * or `base + words > v.length` failing): record each name's inclusive upper
 * bound as the limit minus the other (`base <= v.length - words`). An index
 * `base + k` with `k < words` then proves `< v.length` (compound_index_bounds).
 * The facts mention `words` and `v.length`, so a change to either sweeps them
 * (invalidate_token_facts). A sum that may have wrapped is below any limit, so
 * it says nothing about its parts.
 */
function record_sum_bound(
	rel: "<" | "<=" | ">" | ">=",
	left: BaseNode,
	right: BaseNode,
	status: CheckStatus,
): boolean {
	// Orient as `sum REL limit` with REL an upper bound on the sum.
	let sum: BaseNode = left;
	let limit: BaseNode = right;
	let upper: "<" | "<=" | undefined = rel === "<" || rel === "<=" ? rel : undefined;
	if (!upper) {
		sum = right;
		limit = left;
		upper = rel === ">" ? "<" : "<=";
	}
	while (sum.node_type === "grouped") sum = (sum as unknown as { value: BaseNode }).value;
	if (sum.node_type !== "op" || (sum as OperationNode).op !== "+") return false;
	const add = sum as OperationNode;
	const name = (n: BaseNode) =>
		n.node_type === "value" && /^[A-Za-z_]\w*$/.test((n as ValueNode).value)
			? (n as ValueNode).value
			: undefined;
	// Each side as a plain name (which can carry the fact) or a field path
	// (`x.length`, which can only be the subtracted operand).
	const path = (n: BaseNode) => (n.node_type === "access" ? expr_to_string(n, status) : undefined);
	const a = name(add.left_value) ?? path(add.left_value);
	const b = name(add.right_value) ?? path(add.right_value);
	const lim = expr_to_string(limit, status);
	if (!stays_in_range("up", "+", add.left_value, add.right_value, status)) return false;
	if (!a || !b || !lim || a === b || !/^[A-Za-z_][\w.]*$/.test(a + b)) return false;
	let recorded = false;
	for (const [x, other] of [
		[a, b],
		[b, a],
	]) {
		if (x.includes(".")) continue;
		const decl = status.values.findLast((v) => v.name === x);
		if (!decl) continue;
		recorded = true;
		// `x + other < L` is `x <= L - other - 1`; keep the inclusive form
		// only for `<=` and the strict form otherwise.
		const expr = `${lim} - ${other}`;
		const add_to = (arr: string[] | undefined) =>
			arr?.includes(expr) ? arr : [...(arr ?? []), expr];
		if (upper === "<=") {
			decl.upper_bound_inclusive_exprs = add_to(decl.upper_bound_inclusive_exprs);
		} else {
			decl.upper_bound_exprs = add_to(decl.upper_bound_exprs);
		}
	}
	return recorded;
}

/**
 * Apply extracted bounds to the status's values.
 * Call this when entering an if/while body where the condition establishes bounds.
 */
export function apply_bounds(
	condition: BaseNode,
	status: CheckStatus,
	is_loop = false,
	is_moved = false,
) {
	// Handle && conditions (e.g. j >= 0 && j < list.length)
	if (condition.node_type === "op") {
		const op = condition as OperationNode;
		if (op.op === "&&") {
			apply_bounds(op.left_value, status, is_loop);
			apply_bounds(op.right_value, status, is_loop);
			return;
		}
		// Negated comparison guard (`if !(x.length <= 0)`): the body holds
		// when the inner relation is TRUE, so record the negated operator
		// (< ↔ >=, <= ↔ >). A double negation recurses into its operand.
		// `!(a && b)` records nothing (either negated side alone suffices —
		// sound to skip).
		if (op.op === "!") {
			const inner = op.right_value;
			if (inner.node_type === "op") {
				const iop = inner as OperationNode;
				if (iop.op === "!") {
					apply_bounds(iop.right_value, status, is_loop);
					return;
				}
				const NEGATED: Partial<Record<string, ">" | ">=" | "<" | "<=">> = {
					"<": ">=",
					"<=": ">",
					">": "<=",
					">=": "<",
				};
				const nop = NEGATED[iop.op];
				if (nop && !compares_floats(iop, status)) {
					apply_bounds(
						new OperationNode(condition.start, nop, iop.left_value, iop.right_value, iop.type),
						status,
						is_loop,
					);
					return;
				}
			}
			return;
		}
	}

	// A sum against a limit (`base + words <= v.length`).
	if (condition.node_type === "op") {
		const cmp = condition as OperationNode;
		if (cmp.op === "<" || cmp.op === "<=" || cmp.op === ">" || cmp.op === ">=") {
			record_sum_bound(cmp.op, cmp.left_value, cmp.right_value, status);
		}
	}

	// Equality guard: `arr.length == N` (or `N == arr.length`) tells us the
	// array/string's length is exactly N for the duration of the body. Record
	// it as a point range on the path so `numeric_interval` can resolve `arr.length` and
	// prove e.g. `i < arr.length` for literal `i`. (Loops can't establish this
	// — a `while arr.length == 3` would either run forever or never.)
	if (!is_loop) {
		const eq = extract_equality_length(condition, status);
		if (eq) {
			const decl = status.values.findLast((v) => v.name === eq.target.split(".")[0]);
			if (decl) set_known_path_value(decl, `${eq.target}.${eq.field}`, eq.value);
			return;
		}
	}

	// `r.pos == 3`: both inequalities hold.
	if (condition.node_type === "op" && (condition as OperationNode).op === "==") {
		const { start, left_value, right_value, type } = condition as OperationNode;
		const [path, number] =
			int_literal(right_value) !== undefined
				? [left_value, right_value]
				: [right_value, left_value];
		if (path.node_type === "access" && int_literal(number) !== undefined) {
			for (const op of ["<=", ">="] as const) {
				apply_bounds(new OperationNode(start, op, path, number, type), status, is_loop);
			}
			return;
		}
	}

	// Equality of two non-literal sides (`a.length == b.length`): both
	// inequalities hold, so a bound on one side carries to the other
	// (`i < a.length` gives `i < b.length`).
	if (condition.node_type === "op") {
		const eq = condition as OperationNode;
		const is_int_lit = (x: BaseNode): boolean =>
			x.node_type === "value" && /^[+-]?\d+$/.test((x as ValueNode).value);
		if (eq.op === "==" && !is_int_lit(eq.left_value) && !is_int_lit(eq.right_value)) {
			const type = eq.type;
			// Each inequality is recorded from both sides: a bound is kept on
			// the left operand's own entry, so `a.length == n` must also say
			// `n <= a.length` for `i < n` to chain into `i < a.length`.
			for (const [l, r] of [
				[eq.left_value, eq.right_value],
				[eq.right_value, eq.left_value],
			]) {
				apply_bounds(new OperationNode(eq.start, "<=", l, r, type), status, is_loop);
				apply_bounds(new OperationNode(eq.start, ">=", l, r, type), status, is_loop);
				// A known numeric floor on one side holds for the other: with
				// `curr.length == len` and `len >= 1`, `0 < curr.length`.
				const floor = variable_floor(r, status);
				if (l.node_type === "access" && floor !== undefined) {
					apply_bounds(
						new OperationNode(eq.start, ">=", l, new ValueNode(eq.start, `${floor}`, type), type),
						status,
						is_loop,
					);
				}
			}
			return;
		}
	}

	// Non-zero guard: `n != 0` (either operand order, integer zero literal)
	// proves the variable non-zero for the guarded scope — the divisor
	// contract's discharge (`x / n`, `x % n` carry an implicit `n != 0`).
	// Recorded as a dedicated fact (the var's own canonical path in
	// `nonzero_exprs`): `n != 0` means `n >= 1 || n <= -1`, which no single
	// entry in the bound lists above expresses soundly.
	if (condition.node_type === "op") {
		const nz = condition as OperationNode;
		if (nz.op === "!=") {
			tighten_unequal(nz, status);
			const is_zero_lit = (x: BaseNode): boolean =>
				x.node_type === "value" && /^[+-]?0+$/.test((x as ValueNode).value);
			const as_path = (x: BaseNode): string | undefined => {
				if (x.node_type === "value") {
					const v = (x as ValueNode).value;
					return /^[A-Za-z_][\w.]*$/.test(v) ? v : undefined;
				}
				if (x.node_type === "access") return expr_to_string(x, status);
				return undefined;
			};
			let path: string | undefined;
			if (is_zero_lit(nz.left_value)) path = as_path(nz.right_value);
			else if (is_zero_lit(nz.right_value)) path = as_path(nz.left_value);
			if (path) {
				const base = path.split(".")[0];
				const decl = status.values.findLast((v) => v.name === base);
				if (decl) {
					if (!decl.nonzero_exprs) decl.nonzero_exprs = [];
					if (!decl.nonzero_exprs.includes(path)) decl.nonzero_exprs.push(path);
					raise_floor_past_zero(path, decl, condition.start, status);
					return;
				}
			}
			// `i != j` (two PLAIN names, no zero literal involved): a pairwise
			// disjointness fact for place-scoped element-borrow invalidation.
			// Recorded on both sides' StackValues; scoped like the bounds
			// (branch clones + snapshot_all_bounds), dropped on reassignment.
			const plain_name = (x: BaseNode): string | undefined => {
				if (x.node_type !== "value") return undefined;
				const v = (x as ValueNode).value;
				return /^[A-Za-z_][A-Za-z0-9_]*$/.test(v) ? v : undefined;
			};
			const left_name = plain_name(nz.left_value);
			const right_name = plain_name(nz.right_value);
			if (left_name && right_name && left_name !== right_name) {
				const left_decl = status.values.findLast((v) => v.name === left_name);
				const right_decl = status.values.findLast((v) => v.name === right_name);
				if (left_decl && right_decl) {
					if (!left_decl.disjoint_with) left_decl.disjoint_with = new Set();
					left_decl.disjoint_with.add(right_name);
					if (!right_decl.disjoint_with) right_decl.disjoint_with = new Set();
					right_decl.disjoint_with.add(left_name);
					return;
				}
			}
		}
	}

	// (Once: `a.length < b.length - 1` can be moved back again.)
	const shifted = is_moved ? undefined : without_path_offset(condition, status);
	if (shifted) apply_bounds(shifted, status, is_loop, true);
	const bound = extract_bound(condition, status);
	if (!bound) {
		if (!shifted) apply_shifted_bound(condition, status, is_loop);
		return;
	}
	// A bound against a const defined as `x ± k` holds against its definition
	// too, so the shift-aware paths that match `m + 1` see `i < len`.
	if (/^[A-Za-z_]\w*$/.test(bound.expr)) {
		const def = status.values.findLast((v) => v.name === bound.expr)?.defined_as;
		if (def && def !== bound.var_name) {
			apply_bounds(
				new OperationNode(
					condition.start,
					bound.op as OperationNode["op"],
					string_to_node(bound.var_name),
					string_to_node(def),
					(condition as OperationNode).type,
				),
				status,
				is_loop,
			);
		}
	}

	// For dotted names like "self.length", the StackValue is stored under
	// the base name "self", but bounds are keyed by the full dotted path.
	let var_decl = status.values.findLast((v) => v.name === bound.var_name);
	if (!var_decl && bound.var_name.includes(".")) {
		const base = bound.var_name.split(".")[0];
		var_decl = status.values.findLast((v) => v.name === base);
	}
	if (!var_decl) return;

	// Dotted-path precision: when the bounded name is a field path on the
	// base variable (e.g. "p.a" from a field-referencing out-contract
	// `out.a < xs.length` substituted onto the binding `p`), record the
	// bound under the full path in `path_bounds` too. The shared arrays
	// below cannot distinguish WHICH field of `p` a bound constrains; an
	// access argument like `p.a` reads the path entry so it carries exactly
	// the bounds proven for that path.
	let path_entry: import("../StackValue.ts").PathBounds | undefined;
	if (bound.var_name.includes(".") && bound.var_name !== var_decl.name) {
		if (!var_decl.path_bounds) var_decl.path_bounds = new Map();
		path_entry = var_decl.path_bounds.get(bound.var_name);
		if (!path_entry) {
			path_entry = {};
			var_decl.path_bounds.set(bound.var_name, path_entry);
		}
	}
	// Path-vs-path guard (`b.cap >= a.cap`): record the MIRRORED fact on the
	// expr side's path entry too (`a.cap <= b.cap`). Without the mirror the
	// chain `i < a.cap` + `b.cap >= a.cap` cannot prove `i < b.cap` — the
	// transitive walk from `a.cap` finds no entry (the guard only touched
	// b's path). Both sides are loop-invariant addresses, so the fact is
	// symmetric; the operator flips accordingly.
	const expr_is_path = /^\w+(\.\w+)+$/.test(bound.expr);
	const expr_mirror_target = expr_is_path ? bound.expr.split(".")[0] : undefined;
	let mirror_entry: import("../StackValue.ts").PathBounds | undefined;
	if (expr_mirror_target && bound.expr !== bound.var_name) {
		const expr_decl = status.values.findLast((v) => v.name === expr_mirror_target);
		if (expr_decl) {
			if (!expr_decl.path_bounds) expr_decl.path_bounds = new Map();
			mirror_entry = expr_decl.path_bounds.get(bound.expr);
			if (!mirror_entry) {
				mirror_entry = {};
				expr_decl.path_bounds.set(bound.expr, mirror_entry);
			}
		}
	}
	const push_unique = (arr: string[] | undefined, expr: string): string[] => {
		const out = arr ?? [];
		if (!out.includes(expr)) out.push(expr);
		return out;
	};

	if (bound.op === "<" || bound.op === "<=") {
		const inclusive = bound.op === "<=";
		if (!var_decl.upper_bound_exprs) var_decl.upper_bound_exprs = [];
		if (!var_decl.upper_bound_inclusive_exprs) var_decl.upper_bound_inclusive_exprs = [];
		if (inclusive) {
			var_decl.upper_bound_inclusive_exprs = push_unique(
				var_decl.upper_bound_inclusive_exprs,
				bound.expr,
			);
			if (path_entry) {
				path_entry.upper_inclusive = push_unique(path_entry.upper_inclusive, bound.expr);
			}
			if (mirror_entry && bound.var_name) {
				mirror_entry.lower_inclusive = push_unique(mirror_entry.lower_inclusive, bound.var_name);
			}
		} else {
			var_decl.upper_bound_exprs = push_unique(var_decl.upper_bound_exprs, bound.expr);
			if (path_entry) {
				path_entry.upper = push_unique(path_entry.upper, bound.expr);
			}
			if (mirror_entry && bound.var_name) {
				mirror_entry.lower = push_unique(mirror_entry.lower, bound.var_name);
			}
		}
		// Backwards compat
		var_decl.upper_bound_expr = bound.expr;
		// Numeric upper bound for the verifier's arithmetic path. A strict
		// `j < E` means j's max (exclusive) is E; an inclusive `j <= E`
		// means j's max is E + 1.
		const num = numeric_interval(string_to_node(bound.expr), status);
		if (num) {
			// For a loop body the condition is re-checked every iteration and
			// the variable is reassigned inside, so the bound ESTABLISHES the
			// variable's range for the body (overwrite). For an `if` guard the
			// bound NARROWS (take the tightest upper).
			const hi = bound.op === "<=" ? num.upper : num.upper - 1;
			if (is_loop) {
				var_decl.range_upper = hi;
			} else {
				if (var_decl.range_upper === undefined || hi < var_decl.range_upper)
					var_decl.range_upper = hi;
			}
			if (path_entry) {
				if (is_loop) {
					path_entry.range_upper = hi;
				} else if (path_entry.range_upper === undefined || hi < path_entry.range_upper) {
					path_entry.range_upper = hi;
				}
			}
		}
	} else if (bound.op === ">" || bound.op === ">=") {
		const inclusive = bound.op === ">=";
		if (!var_decl.lower_bound_exprs) var_decl.lower_bound_exprs = [];
		if (!var_decl.lower_bound_inclusive_exprs) var_decl.lower_bound_inclusive_exprs = [];
		if (inclusive) {
			var_decl.lower_bound_inclusive_exprs = push_unique(
				var_decl.lower_bound_inclusive_exprs,
				bound.expr,
			);
			if (path_entry) {
				path_entry.lower_inclusive = push_unique(path_entry.lower_inclusive, bound.expr);
			}
			if (mirror_entry && bound.var_name) {
				mirror_entry.upper_inclusive = push_unique(mirror_entry.upper_inclusive, bound.var_name);
			}
		} else {
			var_decl.lower_bound_exprs = push_unique(var_decl.lower_bound_exprs, bound.expr);
			if (path_entry) {
				path_entry.lower = push_unique(path_entry.lower, bound.expr);
			}
			if (mirror_entry && bound.var_name) {
				mirror_entry.upper = push_unique(mirror_entry.upper, bound.var_name);
			}
		}
		var_decl.lower_bound_expr = bound.expr;
		// Numeric lower bound: `j > E` means j's min (inclusive) is E + 1;
		// `j >= E` means j's min is E.
		const num = numeric_interval(string_to_node(bound.expr), status);
		if (num) {
			const lo = bound.op === ">=" ? num.lower : num.lower + 1;
			if (var_decl.range_lower === undefined || lo > var_decl.range_lower)
				var_decl.range_lower = lo;
			if (path_entry) {
				if (is_loop) {
					path_entry.range_lower = lo;
				} else if (path_entry.range_lower === undefined || lo > path_entry.range_lower) {
					path_entry.range_lower = lo;
				}
			}
		}
	}

	// Between two variables, `start < i` also says `i > start`: a call's contract
	// (`end >= start`) may ask about either one.
	const other = status.values.findLast((v) => v.name === bound.expr);
	if (other && other !== var_decl && bound.var_name === var_decl.name) {
		switch (bound.op) {
			case "<":
				other.lower_bound_exprs = push_unique(other.lower_bound_exprs, bound.var_name);
				break;
			case "<=":
				other.lower_bound_inclusive_exprs = push_unique(
					other.lower_bound_inclusive_exprs,
					bound.var_name,
				);
				break;
			case ">":
				other.upper_bound_exprs = push_unique(other.upper_bound_exprs, bound.var_name);
				break;
			case ">=":
				other.upper_bound_inclusive_exprs = push_unique(
					other.upper_bound_inclusive_exprs,
					bound.var_name,
				);
				break;
		}
	}

	// Inverse bound: a binary comparison also constrains the OTHER operand.
	// For `X < Y` with X having a known numeric lower bound `xlo`, we know
	// `Y > X >= xlo`, so `Y >= xlo + 1` (integers). This lets a loop like
	// `while find < order_len` (with `find = 0`) establish `order_len >= 1`
	// inside the body, so `arr.at(order_len - 1)` verifies.
	// (A struct's own range says nothing of which field it is about.)
	const is_path = bound.var_name !== var_decl.name;
	const lower = is_path ? path_entry?.range_lower : var_decl.range_lower;
	const upper = is_path ? path_entry?.range_upper : var_decl.range_upper;
	apply_inverse_numeric_bound(bound, lower, upper, status);
}

/**
 * `path != 0` holds: an integer already known to be at least zero is at least
 * one. That is what proves `s.at(i - 1)` in `i == 0 || s.at(i - 1) == c`.
 */
function raise_floor_past_zero(path: string, decl: StackValue, start: number, status: CheckStatus) {
	if (path !== decl.name) {
		if (!is_never_negative(path, status)) return;
	} else if (!decl.type || decl.type.is_array || !is_int_type(decl.type.name)) {
		return;
	} else if (!known_nonnegative(decl) || (decl.range_upper ?? Infinity) <= 1) {
		// (A range of just zero makes this path unreachable: leave it be.)
		return;
	}
	const zero = new ValueNode(start, "0", new Type("int"));
	apply_bounds(new OperationNode(start, ">", path_to_node(path), zero, new Type("bool")), status);
}

/**
 * Propagate a comparison's bound onto the OTHER operand's numeric range.
 * E.g. for `find < order_len` with `find.range_lower = 0`, set
 * `order_len.range_lower = 1`. Only handles the simple case where the
 * other side is a bare variable (not an arbitrary expression).
 */
function apply_inverse_numeric_bound(
	bound: { var_name: string; op: string; expr: string } | undefined,
	range_lower: number | undefined,
	range_upper: number | undefined,
	status: CheckStatus,
) {
	if (!bound) return;
	// Other side must be a bare variable name (e.g. "order_len", not "arr.length").
	const m = /^(\w+)$/.exec(bound.expr);
	if (!m) return;
	const other_name = m[1];
	const other_decl = status.values.findLast((v) => v.name === other_name);
	if (!other_decl) return;

	if (bound.op === "<" || bound.op === "<=") {
		// `X < Y` ⟹ `Y > X` ⟹ `Y >= X.range_lower + 1` (strict)
		// `X <= Y` ⟹ `Y >= X` ⟹ `Y >= X.range_lower` (inclusive)
		if (range_lower !== undefined) {
			const new_lo = bound.op === "<" ? range_lower + 1 : range_lower;
			if (other_decl.range_lower === undefined || new_lo > other_decl.range_lower) {
				other_decl.range_lower = new_lo;
			}
		}
	} else if (bound.op === ">" || bound.op === ">=") {
		// `X > Y` ⟹ `Y < X` ⟹ `Y < X.range_upper` (strict, exclusive)
		// `X >= Y` ⟹ `Y <= X` ⟹ `Y <= X.range_upper - 1` ⟹ `Y.range_upper = X.range_upper` (exclusive)
		if (range_upper !== undefined) {
			const new_hi = bound.op === ">" ? range_upper : range_upper + 1;
			if (other_decl.range_upper === undefined || new_hi < other_decl.range_upper) {
				other_decl.range_upper = new_hi;
			}
		}
	}
}

/**
 * Reconstruct a node from a canonical bound string (e.g. "list.length",
 * "n", "self.items.cap") so numeric_interval can resolve it. Handles a bare
 * variable name and a dotted field access.
 */
export function string_to_node(expr: string): BaseNode {
	const parts = expr.split(".");
	let node: BaseNode = new ValueNode(0, parts[0]);
	for (let i = 1; i < parts.length; i++) {
		node = new AccessNode(0, node, new AccessFieldNode(0, parts[i]));
	}
	return node;
}

/**
 * Lower bounds holding on both of two paths: the shared entries, plus the
 * weaker of the two strongest literal floors (`> 2` and `> 3` give `> 2`).
 */
function merge_lower(a: string[] | undefined, b: string[] | undefined): string[] | undefined {
	const out = intersect_strs(a, b);
	if (!out || !a || !b) return out;
	const top = (arr: string[]) => {
		const lits = arr.filter((e) => /^-?\d+$/.test(e)).map((e) => parseInt(e, 10));
		return lits.length > 0 ? Math.max(...lits) : undefined;
	};
	const ta = top(a);
	const tb = top(b);
	if (ta !== undefined && tb !== undefined) {
		const floor = String(Math.min(ta, tb));
		if (!out.includes(floor)) out.push(floor);
	}
	return out;
}

/**
 * After a branch (if / switch / match), keep only the path facts that hold
 * on every path that falls through: `arms` are the statuses of the arms
 * that can fall through, plus the parent's own state when a path skips
 * every arm. Per path: bound lists intersect, ranges widen, and a path
 * missing from any arm loses its facts. With no arm falling through the
 * code after is unreachable and the parent is left as is.
 */
export function merge_path_bounds(status: CheckStatus, arms: CheckStatus[]) {
	if (arms.length === 0) return;
	for (const [i, value] of status.values.entries()) {
		const maps = arms.map((a) => (a === status ? value : a.values[i])?.path_bounds);
		let merged: Map<string, PathBounds> | undefined;
		const first = maps[0];
		if (first && maps.every((m) => m)) {
			for (const [key, entry] of first) {
				const others = maps.slice(1).map((m) => m!.get(key));
				if (others.some((o) => !o)) continue;
				const out: PathBounds = {
					upper: entry.upper?.slice(),
					lower: entry.lower?.slice(),
					upper_inclusive: entry.upper_inclusive?.slice(),
					lower_inclusive: entry.lower_inclusive?.slice(),
					range_lower: entry.range_lower,
					range_upper: entry.range_upper,
				};
				for (const o of others as PathBounds[]) {
					out.upper = intersect_strs(out.upper, o.upper);
					out.lower = merge_lower(out.lower, o.lower);
					out.upper_inclusive = intersect_strs(out.upper_inclusive, o.upper_inclusive);
					out.lower_inclusive = merge_lower(out.lower_inclusive, o.lower_inclusive);
					out.range_lower = union_min(out.range_lower, o.range_lower);
					out.range_upper = union_max(out.range_upper, o.range_upper);
				}
				(merged ??= new Map()).set(key, out);
			}
		}
		value.path_bounds = merged;
	}
}

/**
 * Merge every `var`'s own bounds after a branch, from the arms that can reach
 * the code after it (pass the parent for a path that skips them all): ranges
 * take the loosest ends, and a bound expression is kept only where every arm
 * has it.
 */
export function merge_scalar_bounds(status: CheckStatus, arms: CheckStatus[]) {
	if (arms.length === 0) return;
	for (const [i, value] of status.values.entries()) {
		if (!is_writable_binding(value)) {
			drop_lost_facts(
				value,
				arms.map((a) => a.values[i]),
			);
			continue;
		}
		const [first, ...rest] = arms.map((a) => a.values[i]);
		const merge = <T>(pick: (v: StackValue) => T, join: (a: T, b: T) => T): T =>
			rest.reduce((acc, v) => join(acc, pick(v)), pick(first));
		const same = <T>(a: T | undefined, b: T | undefined) => (a === b ? a : undefined);
		// `if q > 4 { q = 4 }`: one arm knows `q <= 4`, the other `q == 4`. A
		// literal bound any arm has is one every arm has whose range is inside it.
		const literals = (pick: (v: StackValue) => string[] | undefined) => {
			const all = [first, ...rest].flatMap((v) => pick(v) ?? []);
			return [...new Set(all)].filter((e) => /^-?\d+$/.test(e));
		};
		const uppers = literals((v) => v.upper_bound_inclusive_exprs);
		const lowers = literals((v) => v.lower_bound_inclusive_exprs);
		const with_implied = (own: string[] | undefined, implied: string[]) =>
			own || implied.length ? [...new Set([...(own ?? []), ...implied])] : undefined;
		const ceilings = (v: StackValue) => {
			const max = v.range_upper;
			const implied = max === undefined ? [] : uppers.filter((e) => max - 1 <= Number(e));
			return with_implied(v.upper_bound_inclusive_exprs, implied);
		};
		const floors = (v: StackValue) => {
			const min = v.range_lower;
			const implied = min === undefined ? [] : lowers.filter((e) => min >= Number(e));
			return with_implied(v.lower_bound_inclusive_exprs, implied);
		};
		const merged = {
			range_lower: merge((v) => v.range_lower, union_min),
			range_upper: merge((v) => v.range_upper, union_max),
			upper_bound_exprs: merge((v) => v.upper_bound_exprs?.slice(), intersect_strs),
			lower_bound_exprs: merge((v) => v.lower_bound_exprs?.slice(), intersect_strs),
			upper_bound_inclusive_exprs: merge(ceilings, intersect_strs),
			lower_bound_inclusive_exprs: merge(floors, intersect_strs),
			nonzero_exprs: merge((v) => v.nonzero_exprs?.slice(), intersect_strs),
			upper_bound_expr: merge((v) => v.upper_bound_expr, same),
			lower_bound_expr: merge((v) => v.lower_bound_expr, same),
			alias_of: merge((v) => v.alias_of, same),
			is_counter: merge((v) => v.is_counter, same),
		};
		Object.assign(value, merged);

		const lengths = arms.map((a) => known_type_length(a.values[i]));
		if (lengths.some((n) => n !== lengths[0])) {
			forget_type_length(value);
		} else if (lengths[0] !== undefined) {
			value.type = first.type;
		}
	}
}

/**
 * A name that can't be assigned keeps its value through a branch, but not every
 * fact about it: `b < xs.length` dies in an arm that changes `xs`.
 */
function drop_lost_facts(value: StackValue, arms: StackValue[]) {
	const kept = (pick: (v: StackValue) => string[] | undefined) =>
		pick(value)?.filter((e) => arms.every((a) => pick(a)?.includes(e)));
	const still = <T>(pick: (v: StackValue) => T) =>
		arms.every((a) => pick(a) === pick(value)) ? pick(value) : undefined;
	// An arm that narrowed the name has a newer single bound, and the old one
	// in its list.
	const latest = (
		one: (v: StackValue) => string | undefined,
		...lists: ((v: StackValue) => string[] | undefined)[]
	) => {
		const expr = one(value);
		if (expr === undefined) return undefined;
		const holds = (a: StackValue) => one(a) === expr || lists.some((l) => l(a)?.includes(expr));
		return arms.every(holds) ? expr : undefined;
	};
	Object.assign(value, {
		upper_bound_expr: latest(
			(v) => v.upper_bound_expr,
			(v) => v.upper_bound_exprs,
			(v) => v.upper_bound_inclusive_exprs,
		),
		lower_bound_expr: latest(
			(v) => v.lower_bound_expr,
			(v) => v.lower_bound_exprs,
			(v) => v.lower_bound_inclusive_exprs,
		),
		upper_bound_exprs: kept((v) => v.upper_bound_exprs),
		lower_bound_exprs: kept((v) => v.lower_bound_exprs),
		upper_bound_inclusive_exprs: kept((v) => v.upper_bound_inclusive_exprs),
		lower_bound_inclusive_exprs: kept((v) => v.lower_bound_inclusive_exprs),
		nonzero_exprs: kept((v) => v.nonzero_exprs),
		alias_of: still((v) => v.alias_of),
		defined_as: still((v) => v.defined_as),
	});
}

/**
 * Union of two numeric lower bounds: the LOOSEST (smallest) `>=` value that
 * holds across two branches. Returns undefined if either side is undefined
 * (one branch cleared the bound via reassignment) — losing the bound is the
 * sound over-approximation. Used by if/switch reconciliation.
 */
export function union_min(a: number | undefined, b: number | undefined): number | undefined {
	if (a === undefined || b === undefined) return undefined;
	return Math.min(a, b);
}

/**
 * Union of two numeric upper bounds: the LOOSEST (largest) `<` value that
 * holds across two branches. undefined if either side is undefined.
 */
export function union_max(a: number | undefined, b: number | undefined): number | undefined {
	if (a === undefined || b === undefined) return undefined;
	return Math.max(a, b);
}

/**
 * Intersection of two bound-expression lists: only expressions that hold in
 * BOTH branches survive the merge. Returns undefined when either side is
 * undefined (one branch cleared its bounds via reassignment).
 */
export function intersect_strs(
	a: string[] | undefined,
	b: string[] | undefined,
): string[] | undefined {
	if (a === undefined || b === undefined) return undefined;
	const out: string[] = [];
	for (const e of a) {
		if (b.includes(e)) out.push(e);
	}
	return out;
}

/**
 * Handle a comparison whose LEFT operand is `v ± c` (e.g. `i + 5 < textlen`).
 * Shifts the bound onto the bare variable `v`: `i + 5 < E` ⇒ `i < E - 5`, so
 * `v`'s numeric upper bound becomes `E - c`. This lets guards like
 * `if i + 5 < len { arr.at(i + 1) }` verify. Sets both the numeric range and
 * the string bound expr (shifted) so the flow path also matches.
 */
/** The proven numeric lower bound of a plain variable, if any. */
function variable_floor(node: BaseNode, status: CheckStatus): number | undefined {
	if (node.node_type !== "value") return undefined;
	const name = (node as ValueNode).value;
	if (!/^[A-Za-z_]\w*$/.test(name)) return undefined;
	return status.values.findLast((v) => v.name === name)?.range_lower;
}

/**
 * Whether adding `offset` to a field, or taking it away, can't wrap, by what the field's
 * own struct compares it with: `pos: pos >= 0 && pos <= xs.length`.
 */
function is_far_from_limits(field: BaseNode, offset: number, status: CheckStatus): boolean {
	const path = expr_to_string(field, status);
	const type = path ? field_at_path(path, status)?.type : undefined;
	if (!type || type.is_array || type.is_nullable || (type.name || "int") !== "int") return false;
	const is_within = (op: "<=" | ">=", n: number) =>
		proves_linearly(new OperationNode(0, op, field, new ValueNode(0, `${n}`), type), status);
	return Math.abs(offset) <= MAX_STEP && is_within("<=", FAR) && is_within(">=", -FAR);
}

/** Longer than any array, and far below where an `int` wraps. */
const FAR = 2 ** 50;

/** `r.pos < xs.length - 1` for `r.pos + 1 < xs.length`, if neither can wrap. */
function without_path_offset(condition: BaseNode, status: CheckStatus): BaseNode | undefined {
	if (condition.node_type !== "op") return undefined;
	const { start, type } = condition as OperationNode;
	let { op, left_value: left, right_value: right } = condition as OperationNode;
	if (op !== "<" && op !== "<=" && op !== ">" && op !== ">=") return undefined;
	// `xs.length > r.pos + 1`
	if (left.node_type !== "op") [op, left, right] = [flip_comparison(op), right, left];
	if (left.node_type !== "op") return undefined;
	const sum = left as OperationNode;
	const offset = int_literal(sum.right_value);
	if ((sum.op !== "+" && sum.op !== "-") || offset === undefined) return undefined;
	if (sum.left_value.node_type !== "access") return undefined;
	const limit = expr_to_string(right, status);
	if (!limit || !/^(-?\d+|[A-Za-z_][\w.]*( [+-] \d+)?)$/.test(limit)) return undefined;
	const moved = parse_bound(shift_offset_expr(limit, sum.op === "+" ? -offset : offset));
	// (The new one is checked by `extract_bound`.)
	if (!moved || !offset_stays_in_range(right, status)) return undefined;
	if (!offset_stays_in_range(left, status) && !is_far_from_limits(sum.left_value, offset, status)) {
		return undefined;
	}
	return new OperationNode(start, op, sum.left_value, moved, type);
}

export function apply_shifted_bound(condition: BaseNode, status: CheckStatus, is_loop = false) {
	if (condition.node_type !== "op") return;
	const op = condition as OperationNode;
	if (op.op !== "<" && op.op !== "<=" && op.op !== ">" && op.op !== ">=") return;
	let var_name: string | undefined;
	let offset = 0;
	const left = op.left_value;
	if (left.node_type === "op") {
		const lop = left as OperationNode;
		if (lop.op === "+" || lop.op === "-") {
			if (
				lop.left_value.node_type === "value" &&
				/^[+-]?\d+$/.test((lop.left_value as ValueNode).value)
			) {
				// `5 - i < n` bounds `i` from the other side.
				if (lop.op === "-") return;
				offset = parseInt((lop.left_value as ValueNode).value, 10);
				if (lop.right_value.node_type === "value") var_name = (lop.right_value as ValueNode).value;
			} else if (
				lop.right_value.node_type === "value" &&
				/^[+-]?\d+$/.test((lop.right_value as ValueNode).value)
			) {
				offset = parseInt((lop.right_value as ValueNode).value, 10);
				if (lop.op === "-") offset = -offset;
				if (lop.left_value.node_type === "value") var_name = (lop.left_value as ValueNode).value;
			}
		}
	}
	if (!var_name) return;
	const var_decl = status.values.findLast((v) => v.name === var_name);
	if (!var_decl) return;
	// `i + 1 < n` also holds when `i + 1` wrapped, and then `i` is huge.
	if (!offset_stays_in_range(left, status)) return;

	// Numeric bound: shift the right side by -offset.
	const rnum = numeric_interval(op.right_value, status);
	if (rnum) {
		if (op.op === "<" || op.op === "<=") {
			const hi = op.op === "<=" ? rnum.upper - offset : rnum.upper - 1 - offset;
			// Loop body: establish (overwrite) the upper bound; `if` guard: narrow.
			if (is_loop) {
				var_decl.range_upper = hi;
			} else {
				if (var_decl.range_upper === undefined || hi < var_decl.range_upper)
					var_decl.range_upper = hi;
			}
		} else if (op.op === ">" || op.op === ">=") {
			const lo = op.op === ">=" ? rnum.lower - offset : rnum.lower - offset + 1;
			if (var_decl.range_lower === undefined || lo > var_decl.range_lower)
				var_decl.range_lower = lo;
		}
	}

	// String bound expr (shifted) so the flow path also matches accesses that
	// reference the same `E` directly.
	// `<=` / `>=` keep their inclusive sense: `v + 1 <= E` is `v <= E - 1`,
	// not `v < E - 1`.
	const expr_str = expr_to_string(op.right_value, status);
	if (expr_str) {
		const shifted = `${expr_str} ${offset >= 0 ? "-" : "+"} ${Math.abs(offset)}`;
		const push = (arr: string[] | undefined): string[] => {
			const out = arr ?? [];
			if (!out.includes(shifted)) out.push(shifted);
			return out;
		};
		if (op.op === "<") {
			var_decl.upper_bound_exprs = push(var_decl.upper_bound_exprs);
			var_decl.upper_bound_expr = shifted;
		} else if (op.op === "<=") {
			var_decl.upper_bound_inclusive_exprs = push(var_decl.upper_bound_inclusive_exprs);
		} else if (op.op === ">") {
			var_decl.lower_bound_exprs = push(var_decl.lower_bound_exprs);
			var_decl.lower_bound_expr = shifted;
		} else {
			var_decl.lower_bound_inclusive_exprs = push(var_decl.lower_bound_inclusive_exprs);
		}
	}
}

/**
 * Sweep every stored fact that REFERENCES `token` (any variable reassigned
 * or shadowed, or bound through a `ref` argument): offset facts are only as
 * fresh as their offset operand, and facts live on the BOUNDED variable's
 * entry — a mutation of the offset variable would otherwise leave a stale
 * `j < n - d` in place after `d` changed. Entries whose OWN name matches
 * are skipped (their facts die by entry shadowing on the reassignment
 * itself).
 */
export function invalidate_token_facts(
	token: string,
	status: CheckStatus,
	lower_only = false,
	shrinks_by = 0,
) {
	const re = new RegExp(`\\b${token.replace(/[.]/g, "\\.")}\\b`);
	const scrub = (arr?: string[]): string[] | undefined => {
		if (!arr) return arr;
		const out = arr.filter((e) => !re.test(e));
		return out.length === arr.length ? arr : out.length > 0 ? out : undefined;
	};
	const upper = (arr?: string[]) => (lower_only ? arr : scrub(arr));
	const move_upper = (strict?: string[], inclusive?: string[]) =>
		shrinks_by > 0 ? move_upper_bounds(token, shrinks_by, strict, inclusive) : undefined;
	for (const v of status.values) {
		if (v.name === token) continue;
		const moved = move_upper(v.upper_bound_exprs, v.upper_bound_inclusive_exprs);
		v.upper_bound_exprs = upper(v.upper_bound_exprs);
		v.lower_bound_exprs = scrub(v.lower_bound_exprs);
		v.upper_bound_inclusive_exprs = upper(v.upper_bound_inclusive_exprs);
		v.lower_bound_inclusive_exprs = scrub(v.lower_bound_inclusive_exprs);
		if (!lower_only && v.upper_bound_expr && re.test(v.upper_bound_expr)) {
			v.upper_bound_expr = undefined;
		}
		if (v.lower_bound_expr && re.test(v.lower_bound_expr)) v.lower_bound_expr = undefined;
		for (const e of moved?.strict ?? []) v.upper_bound_exprs = push_new(v.upper_bound_exprs, e);
		for (const e of moved?.inclusive ?? []) {
			v.upper_bound_inclusive_exprs = push_new(v.upper_bound_inclusive_exprs, e);
		}
		// `const n = xs.length` or `const len = m + 1` no longer stands for a
		// path or a definition whose variable has changed.
		if (!token.includes(".")) {
			if (v.alias_of && re.test(v.alias_of)) v.alias_of = undefined;
			if (v.defined_as && re.test(v.defined_as)) v.defined_as = undefined;
		}
		if (v.path_bounds) {
			for (const pb of v.path_bounds.values()) {
				const moved = move_upper(pb.upper, pb.upper_inclusive);
				pb.upper = upper(pb.upper);
				pb.upper_inclusive = upper(pb.upper_inclusive);
				for (const e of moved?.strict ?? []) pb.upper = push_new(pb.upper, e);
				for (const e of moved?.inclusive ?? []) {
					pb.upper_inclusive = push_new(pb.upper_inclusive, e);
				}
				pb.lower = scrub(pb.lower);
				pb.lower_inclusive = scrub(pb.lower_inclusive);
			}
		}
	}
}

/**
 * What upper bounds by `token` become once it has shrunk by at most `by`: `i < n - 1`
 * gives `i < n`, and `i < n` gives `i <= n`. A bound above `token` itself is dropped,
 * since adding to it could wrap.
 */
function move_upper_bounds(token: string, by: number, strict?: string[], inclusive?: string[]) {
	const moved = { strict: [] as string[], inclusive: [] as string[] };
	const offset = (expr: string): number | undefined => {
		if (expr === token) return by;
		const parts = /^(\S+) - (\d+)$/.exec(expr);
		return parts?.[1] === token ? by - Number(parts[2]) : undefined;
	};
	for (const expr of strict ?? []) {
		const n = offset(expr);
		if (n !== undefined && n <= 0) moved.strict.push(shift_offset_expr(token, n));
		else if (n === 1) moved.inclusive.push(token);
	}
	for (const expr of inclusive ?? []) {
		const n = offset(expr);
		if (n !== undefined && n <= 0) moved.inclusive.push(shift_offset_expr(token, n));
	}
	return moved;
}

/**
 * Clear flow-sensitive bounds on a variable (call on reassignment).
 */
export function clear_bounds(name: string, status: CheckStatus) {
	const decl = status.values.findLast((v) => v.name === name);
	if (decl) {
		decl.upper_bound_exprs = undefined;
		decl.lower_bound_exprs = undefined;
		decl.upper_bound_inclusive_exprs = undefined;
		decl.lower_bound_inclusive_exprs = undefined;
		decl.upper_bound_expr = undefined;
		decl.lower_bound_expr = undefined;
		decl.path_bounds = undefined;
	}
}

/**
 * Substitute `out` and parameter names in a return-constraint expression with
 * caller-side expressions. Used to translate a function's `out TYPE: contract`
 * into bounds on the caller's LHS variable.
 *
 * Returns a new OperationNode tree (shallow clone where needed) with:
 *   - ValueNode("out") replaced with ValueNode(lhs_name), or with what the
 *     map has for `out`
 *   - ValueNode(param_name) replaced with the matching arg expression
 */
export function substitute_constraint(
	node: BaseNode,
	lhs_name: string,
	param_to_arg: Map<string, BaseNode>,
	visited: Set<BaseNode> = new Set(),
): BaseNode {
	if (visited.has(node)) return node;
	visited.add(node);

	if (node.node_type === "value") {
		const vn = node as ValueNode;
		if (vn.value === "out") {
			return param_to_arg.get("out") ?? new ValueNode(vn.start, lhs_name, vn.type);
		}
		const arg = param_to_arg.get(vn.value);
		if (arg) return arg;
		return node;
	}

	if (node.node_type === "op") {
		const op = node as OperationNode;
		return new OperationNode(
			op.start,
			op.op,
			substitute_constraint(op.left_value, lhs_name, param_to_arg, visited),
			substitute_constraint(op.right_value, lhs_name, param_to_arg, visited),
			op.type,
		);
	}

	if (node.node_type === "access") {
		const access = node as AccessNode;
		// Recurse into the target so `self.count` has its `self` replaced with
		// the caller's receiver. The accessed field name is left as-is.
		return new AccessNode(
			access.start,
			substitute_constraint(access.target, lhs_name, param_to_arg, visited),
			access.access,
		);
	}

	return node;
}

/**
 * Bounds collected from a call node's (substituted) return contract — the
 * same decoration the nested-call path reads (see collect_return_bounds).
 */
export interface ReturnBounds {
	upper: string[];
	lower: string[];
	upper_inclusive: string[];
	lower_inclusive: string[];
}

/** Extract `return_bounds` from a value node that is a call (or wraps one). */
export function call_return_bounds(value: BaseNode): ReturnBounds | undefined {
	if (!value) return undefined;
	if (value.node_type === "func_call" || value.node_type === "access_func") {
		return (value as any).return_bounds as ReturnBounds | undefined;
	}
	if (value.node_type === "access" && (value as AccessNode).access.node_type === "access_func") {
		return ((value as AccessNode).access as any).return_bounds as ReturnBounds | undefined;
	}
	return undefined;
}

/**
 * Transfer a call's return-contract bounds onto the variable the call result
 * is bound to (`const int m = mid(xs)` / `m = mid(xs)`). Without this, only
 * the nested form `xs.at(mid(xs))` carried the contract (via the call node's
 * `return_bounds` decoration); binding to a variable dropped it and forced
 * unreadable nesting. Uses the same bounds as the nested path
 * (collect_return_bounds), so both forms verify identically.
 */
export function apply_return_bounds_to_var(
	name: string,
	rb: ReturnBounds | undefined,
	status: CheckStatus,
) {
	if (!rb) return;
	const decl = status.values.findLast((v) => v.name === name);
	if (!decl) return;
	const push = (arr: string[] | undefined, add: string[]) =>
		arr ? (arr.push(...add.filter((e) => !arr.includes(e))), arr) : add.slice();
	if (rb.upper.length) decl.upper_bound_exprs = push(decl.upper_bound_exprs, rb.upper);
	if (rb.lower.length) decl.lower_bound_exprs = push(decl.lower_bound_exprs, rb.lower);
	if (rb.upper_inclusive.length)
		decl.upper_bound_inclusive_exprs = push(decl.upper_bound_inclusive_exprs, rb.upper_inclusive);
	if (rb.lower_inclusive.length)
		decl.lower_bound_inclusive_exprs = push(decl.lower_bound_inclusive_exprs, rb.lower_inclusive);
}

/**
 * Build an expression node tree from a dotted path string (e.g. "list",
 * "self.items") for use in return-contract substitution. Used to map `self`
 * onto the caller's receiver path.
 */
export function path_to_node(path: string): BaseNode {
	const parts = path.split(".");
	let node: BaseNode = new ValueNode(0, parts[0]);
	for (let i = 1; i < parts.length; i++) {
		node = new AccessNode(0, node, new AccessFieldNode(0, parts[i]));
	}
	return node;
}

/**
 * Collect the upper/lower bound expressions from a (substituted) return
 * contract, walking `&&`-combined comparisons. The left operand is assumed to
 * be the return value (`out`); only the comparison operator and the right-hand
 * expression are extracted. Used to propagate a call's return-contract bounds
 * onto the call node so an enclosing call can verify its parameter constraint
 * against the returned value (e.g. `g.at(g.edge_target(e))`).
 *
 * A strict comparison (`<`, `>`) goes in `upper`/`lower` and an inclusive one
 * in `upper_inclusive`/`lower_inclusive`: `out <= xs.length` allows
 * `xs.length` itself, which is no index. Equality is both inclusive bounds.
 * (`extract_bound` only covers `<`/`<=`/`>`/`>=`, so `==` is handled here.)
 */
export function collect_return_bounds(
	node: BaseNode,
	status?: CheckStatus,
): {
	upper: string[];
	lower: string[];
	upper_inclusive: string[];
	lower_inclusive: string[];
} {
	const upper: string[] = [];
	const lower: string[] = [];
	const upper_inclusive: string[] = [];
	const lower_inclusive: string[] = [];
	function walk(n: BaseNode) {
		if (n.node_type !== "op") return;
		const op = n as OperationNode;
		if (op.op === "&&") {
			walk(op.left_value);
			walk(op.right_value);
			return;
		}
		if (op.op === "==") {
			// Symmetric: prefer the left operand as the return-value side
			// (the `out` convention), fall back to the right.
			let expr: string | undefined;
			if (op.left_value.node_type === "value" || op.left_value.node_type === "access") {
				expr = expr_to_string(op.right_value, status);
			} else if (op.right_value.node_type === "value" || op.right_value.node_type === "access") {
				expr = expr_to_string(op.left_value, status);
			}
			if (expr) {
				if (!upper_inclusive.includes(expr)) upper_inclusive.push(expr);
				if (!lower_inclusive.includes(expr)) lower_inclusive.push(expr);
			}
			return;
		}
		const bound = extract_bound(n, status);
		if (bound) {
			const into =
				bound.op === "<"
					? upper
					: bound.op === "<="
						? upper_inclusive
						: bound.op === ">"
							? lower
							: lower_inclusive;
			if (!into.includes(bound.expr)) into.push(bound.expr);
		}
	}
	walk(node);
	return { upper, lower, upper_inclusive, lower_inclusive };
}

/**
 * Extract a compile-time length from a return contract clause of the form
 * `out.length == <int literal>` (after substitution, e.g. `_return.length == 5`).
 * Walks `&&`-combined contracts. Returns the literal as a string, or undefined.
 * This powers the BUILD path: an `Array.with(elem, 5)` result needs its type to
 * carry `.length = 5` so the inline `to_string` paths (which unroll a literal
 * number of elements) fire instead of emitting a call to a never-emitted
 * `Array_T_to_string`. The bounds-check half is handled separately by
 * exact path facts (`known_path_value`); this is purely for codegen.
 *
 * With `length_of`, the right side may also be arithmetic over other arrays'
 * lengths (`out.length == self.length + other.length` on `Array.add`,
 * `out.length == self.length` on `copy`): each `X.length` resolves to X's
 * literal length through `length_of`, so any function whose contract pins
 * its result length gets the same inference.
 */
export function collect_return_length(
	node: BaseNode,
	length_of?: (n: BaseNode) => number | undefined,
): string | undefined {
	const evaluate = (n: BaseNode): number | undefined => {
		if (n.node_type === "value") {
			const v = (n as ValueNode).value;
			return /^[+-]?\d+$/.test(v) ? Number(v) : undefined;
		}
		if (n.node_type === "access" && length_of) {
			const a = n as AccessNode;
			if (a.access.node_type !== "access_field") return undefined;
			if ((a.access as AccessFieldNode).name !== "length") return undefined;
			return length_of(a.target);
		}
		if (n.node_type === "op") {
			const o = n as OperationNode;
			if (o.op !== "+" && o.op !== "-" && o.op !== "*") return undefined;
			const l = evaluate(o.left_value);
			const r = l === undefined ? undefined : evaluate(o.right_value);
			if (l === undefined || r === undefined) return undefined;
			return o.op === "+" ? l + r : o.op === "-" ? l - r : l * r;
		}
		return undefined;
	};
	let result: string | undefined;
	function walk(n: BaseNode) {
		if (result !== undefined) return;
		if (n.node_type !== "op") return;
		const op = n as OperationNode;
		if (op.op === "&&") {
			walk(op.left_value);
			walk(op.right_value);
			return;
		}
		if (op.op !== "==") return;
		for (const [len_side, val_side] of [
			[op.left_value, op.right_value],
			[op.right_value, op.left_value],
		]) {
			if (len_side.node_type !== "access") continue;
			const access = len_side as AccessNode;
			if (access.access.node_type !== "access_field") continue;
			const length_field = (access.access as AccessFieldNode).name;
			if (length_field !== "length" && length_field !== "count" && length_field !== "cap") continue;
			if (val_side.node_type === "value") {
				if (!/^[+-]?\d+$/.test((val_side as ValueNode).value)) continue;
				result = (val_side as ValueNode).value;
				return;
			}
			// An arithmetic right side only describes the result when the
			// left side is the result's own length (`_return.length`).
			if (length_field !== "length" || !length_of) continue;
			if (access.target.node_type !== "value") continue;
			if ((access.target as ValueNode).value !== "_return") continue;
			const n = evaluate(val_side);
			if (n === undefined || n < 0) continue;
			result = n.toString();
			return;
		}
	}
	walk(node);
	return result;
}

/** Whether a bound names the variable: said of its old value, it isn't one of the new. */
function mentions(expr: string, name: string): boolean {
	return (expr.match(/[A-Za-z_][\w.]*/g) ?? []).some((path) => path.split(".")[0] === name);
}

function is_nonzero(node: BaseNode, status: CheckStatus): boolean {
	const path = expr_to_string(node, status);
	const decl = path && status.values.findLast((v) => v.name === path.split(".")[0]);
	return !!decl && (!!decl.nonzero_exprs?.includes(path) || is_never_zero(path, status));
}

function push_new(arr: string[] | undefined, expr: string): string[] {
	const out = arr ?? [];
	if (!out.includes(expr)) out.push(expr);
	return out;
}

/**
 * Shift a bound expression string (`base`, `base - a`, `base + a`) by a
 * constant `c`, combining offsets numerically: `(base - a) + c` → `base - (a - c)`.
 * This keeps bounds in a canonical `base ± offset` form so symbolic
 * implication (evaluate_const_condition.ts) can compare them.
 */
export function shift_offset_expr(expr: string, c: number): string {
	if (c === 0) return expr;
	if (/^-?\d+$/.test(expr)) return String(parseInt(expr, 10) + c);
	// Parse to a SIGNED offset so shifting combines correctly:
	// "base - 5" → -5; "base + 3" → +3; "base" → 0.
	let signed = 0;
	let base = expr;
	let m = expr.match(/^(\w+(?:\.\w+)*)\s*-\s*(\d+)$/);
	if (m) {
		base = m[1];
		signed = -parseInt(m[2], 10);
	} else {
		m = expr.match(/^(\w+(?:\.\w+)*)\s*\+\s*(\d+)$/);
		if (m) {
			base = m[1];
			signed = parseInt(m[2], 10);
		}
	}
	const off = signed + c;
	if (off === 0) return base;
	return `${base} ${off > 0 ? "+" : "-"} ${Math.abs(off)}`;
}

/**
 * Track flow-sensitive knowledge gained from a declaration/assignment.
 * Currently handles:
 *   - `var int x = Y.field`     → x becomes an alias for "Y.field"
 *   - `var int x = a % b`        → x.range_lower = 0, x.range_upper = b
 *                                  (when b is a known positive constant)
 *   - `var int x = N`            → x.range_lower = N, x.range_upper = N + 1
 *                                  (the value IS N, until reassigned)
 *
 * Call this AFTER the variable has been pushed to status.values.
 *
 * `reassigned_self_bounds` is an optional snapshot of the LHS variable's
 * bounds BEFORE they were cleared by `check_assignment_node`. It's used
 * when the RHS is a shifted bound like `i = i + N`: the base operand (`i`)
 * is the same as the LHS, so by the time this runs, the lookup of `base_decl`
 * in `status.values` would find an already-cleared StackValue. The snapshot
 * lets case (4) below see the original bounds (e.g. `i >= 0` ⇒ new `i >= N`).
 */
export function track_assignment_bounds(
	var_name: string,
	value: BaseNode,
	status: CheckStatus,
	reassigned_self_bounds?: BoundsSnapshot,
) {
	const decl = status.values.findLast((v) => v.name === var_name);
	if (!decl) return;
	const before = reassigned_self_bounds && { name: var_name, facts: reassigned_self_bounds };
	// (Read before the variable's own facts change under them.)
	const is_int = is_int_type(decl.type?.name ?? "") && !decl.type.is_array;
	const limits = is_int ? limits_of(value, status, before) : {};
	track_value_bounds(decl, value, status, reassigned_self_bounds);
	// (What any value of the type is says nothing new.)
	const own = value_range(decl.type);
	const { lower, upper } = limits;
	if (lower !== undefined && lower !== own?.lower) {
		decl.range_lower = Math.max(decl.range_lower ?? -Infinity, lower);
	}
	if (upper !== undefined && upper !== own?.upper) {
		decl.range_upper = Math.min(decl.range_upper ?? Infinity, upper + 1);
	}
	add_declared_facts(decl, value, limits, status);
}

function track_value_bounds(
	decl: StackValue,
	value: BaseNode,
	status: CheckStatus,
	reassigned_self_bounds?: BoundsSnapshot,
) {
	const var_name = decl.name;

	if (value.node_type === "value" && value.is_moved) {
		carry_moved_facts((value as ValueNode).value, decl, status);
	}

	const before = reassigned_self_bounds && { name: var_name, facts: reassigned_self_bounds };
	decl.is_counter = starts_counter(decl.type, value, status, before) || undefined;

	// 1) Field-access alias: `var int cap = self.keys.cap` → cap alias_of "self.keys.cap"
	//    Lets bounds on `cap` flow through to verifications involving `self.keys.cap".
	//    For fields declared to be at least zero, also record explicit
	//    inclusive bounds (`cap <= self.keys.cap`, `cap >= self.keys.cap`) and a
	//    `range_lower = 0`. The alias alone is lossy: an if-else reconciliation
	//    that copies the if-branch's state can lose `e <= text.length` for a
	//    clamp like `if e > text.length { e = text.length }` when the negated
	//    bound is also recorded on the parent — pinning both sides here makes
	//    the bound survive the merge and lets `e >= 0` verify via the
	//    non-negative access path. It also lets `n >= m` verify when n aliases
	//    a non-negative access and m has range [0, 1) (e.g. `end >= start`
	//    where end aliases text.length and start is `var int s = 0`).
	if (value.node_type === "access") {
		const field_str = expr_to_string(value, status);
		if (field_str) {
			// (Nothing else can name the temporary an element is taken out of.)
			if (!field_str.startsWith("_unwrap_")) decl.alias_of = field_str;
			if (is_never_zero(field_str, status)) decl.nonzero_exprs = [decl.name];
			if (is_never_negative(field_str, status)) {
				if (!decl.upper_bound_inclusive_exprs) decl.upper_bound_inclusive_exprs = [];
				if (!decl.upper_bound_inclusive_exprs.includes(field_str)) {
					decl.upper_bound_inclusive_exprs.push(field_str);
				}
				if (!decl.lower_bound_inclusive_exprs) decl.lower_bound_inclusive_exprs = [];
				if (!decl.lower_bound_inclusive_exprs.includes(field_str)) {
					decl.lower_bound_inclusive_exprs.push(field_str);
				}
				decl.upper_bound_expr = field_str;
				decl.lower_bound_expr = field_str;
				decl.range_lower = 0;
			}
			return;
		}
	}

	// 2) Modulo range: `var int idx = a % b` → 0 <= idx < b, or -b < idx when
	//    `a` may be negative
	//    (only when b is a positive compile-time constant)
	if (value.node_type === "op") {
		const op = value as OperationNode;
		if (op.op === "%") {
			const right_const = int_literal(op.right_value);
			// `a = (a + 1) % xs.length`, with a divisor that is above zero.
			const divisor = expr_to_string(op.right_value, status);
			const low = lowest(op.right_value, status) ?? -1;
			const above_zero = low > 0 || (low === 0 && is_nonzero(op.right_value, status));
			if (divisor && above_zero && !mentions(divisor, var_name)) {
				decl.upper_bound_exprs = push_new(decl.upper_bound_exprs, divisor);
				if ((lowest(op.left_value, status, before) ?? -1) >= 0) decl.range_lower = 0;
			}
			// The remainder takes the dividend's sign: `-1 % 3` is `-1`.
			const floor = (n: number) => ((lowest(op.left_value, status, before) ?? -1) >= 0 ? 0 : 1 - n);
			if (right_const !== undefined && right_const > 0) {
				decl.range_lower = floor(right_const);
				decl.range_upper = right_const;
			} else if (op.right_value.node_type === "value") {
				// b is a runtime variable; track its bound if known
				const right_name = (op.right_value as ValueNode).value;
				const right_decl = status.values.findLast((v) => v.name === right_name);
				if (right_decl?.const_value !== undefined && typeof right_decl.const_value === "number") {
					if (right_decl.const_value > 0) {
						decl.range_lower = floor(right_decl.const_value);
						decl.range_upper = right_decl.const_value;
					}
				}
			}
		}
	}

	// 3) Literal initialization: `var int i = 5` → range [5, 6), so the value
	//    is provably 5. Cleared on reassignment by check_assignment_node.
	const lit = int_literal(value);
	if (lit !== undefined) {
		decl.range_lower = lit;
		decl.range_upper = lit + 1;
	}

	// 4) Shifted bound: `var int j = i + 1` / `j - 2` / `2 + k` where the
	//    operand is a known-bounded variable. Shift the operand's proven bounds
	//    by the constant offset so `j >= 0` (and the upper bound) flow through.
	if (value.node_type === "op") {
		const op = value as OperationNode;
		if (op.op === "+" || op.op === "-") {
			const left = op.left_value;
			const right = op.right_value;
			let base: BaseNode | undefined;
			let offset = 0;
			if (left.node_type === "value" && /^[+-]?\d+$/.test((left as ValueNode).value)) {
				offset = parseInt((left as ValueNode).value, 10);
				if (op.op === "+") base = right;
				else if (right.node_type === "value") {
					// `j = 5 - i`: the ends of `i`, the other way round.
					const name = (right as ValueNode).value;
					const from =
						name === var_name && reassigned_self_bounds
							? reassigned_self_bounds
							: status.values.findLast((v) => v.name === name);
					const range = from && subtracted_range(offset, from);
					if (range && stays_in_range("up", "-", left, right, status, before)) {
						decl.range_lower = range.range_lower;
					}
					if (range && stays_in_range("down", "-", left, right, status, before)) {
						decl.range_upper = range.range_upper;
						if (range.range_upper !== undefined) {
							decl.upper_bound_exprs = [String(range.range_upper)];
						}
					}
				}
			} else if (right.node_type === "value" && /^[+-]?\d+$/.test((right as ValueNode).value)) {
				offset = parseInt((right as ValueNode).value, 10);
				base = left;
				if (op.op === "-") offset = -offset;
			}
			if (base?.node_type === "value" && offset !== 0) {
				const base_name = (base as ValueNode).value;
				// When the LHS is being reassigned to `LHS + N`, the base operand
				// IS the LHS — but its bounds have already been cleared by the
				// time we get here. Use the snapshot captured before clearing.
				const base_decl =
					base_name === var_name && reassigned_self_bounds
						? reassigned_self_bounds
						: status.values.findLast((v) => v.name === base_name);
				if (base_decl) {
					const shift = (exprs?: string[]) =>
						(exprs ?? []).map((e) => shift_offset_expr(e, offset));
					// Moved away from a bound, it is still within it, which is what an
					// `if` keeps when its other arm leaves the variable alone.
					const shift_away = (exprs?: string[]) => {
						const plain = (exprs ?? []).filter((e) => !e.includes(" "));
						return [...new Set([...shift(exprs), ...plain])];
					};
					const shift_lower = (exprs?: string[]) => (offset > 0 ? shift_away(exprs) : shift(exprs));
					const shift_upper = (exprs?: string[]) => (offset < 0 ? shift_away(exprs) : shift(exprs));
					const sign = op.op;
					const fits_up = stays_in_range("up", sign, left, right, status, before);
					const fits_down = stays_in_range("down", sign, left, right, status, before);
					if (fits_up) {
						decl.lower_bound_exprs = shift_lower(base_decl.lower_bound_exprs);
						decl.lower_bound_inclusive_exprs = shift_lower(base_decl.lower_bound_inclusive_exprs);
						if (base_decl.range_lower !== undefined)
							decl.range_lower = base_decl.range_lower + offset;
					}
					if (fits_down) {
						decl.upper_bound_exprs = shift_upper(base_decl.upper_bound_exprs);
						decl.upper_bound_inclusive_exprs = shift_upper(base_decl.upper_bound_inclusive_exprs);
						if (base_decl.range_upper !== undefined)
							decl.range_upper = base_decl.range_upper + offset;
					}
					// The reverse relation, kept on the base: `const len = m + 1`
					// gives `m < len`, so a bound on `len` (`len <= a.length`)
					// carries to `m`. Only for a const binding of a live base;
					// facts naming `len` are swept if `len` could change.
					if (
						fits_up &&
						fits_down &&
						decl.declaration === "const" &&
						base_decl === status.values.findLast((v) => v.name === base_name)
					) {
						decl.defined_as = `${base_name} ${offset >= 0 ? "+" : "-"} ${Math.abs(offset)}`;
						const live = base_decl as StackValue;
						const k = Math.abs(offset);
						if (offset === 1) {
							live.upper_bound_exprs = push_new(live.upper_bound_exprs, var_name);
						} else if (offset > 0) {
							live.upper_bound_inclusive_exprs = push_new(
								live.upper_bound_inclusive_exprs,
								`${var_name} - ${k}`,
							);
						} else if (offset === -1) {
							live.lower_bound_exprs = push_new(live.lower_bound_exprs, var_name);
						} else {
							live.lower_bound_inclusive_exprs = push_new(
								live.lower_bound_inclusive_exprs,
								`${var_name} + ${k}`,
							);
						}
					}
				}
			}
		}
	}

	// A step by a variable (`i += step`): a sum of two numbers that are at least
	// zero is too, as long as it fits.
	if (value.node_type === "op" && (value as OperationNode).op === "+") {
		const { left_value: a, right_value: b } = value as OperationNode;
		const low = (n: BaseNode) => lowest(n, status, before);
		if (decl.range_lower === undefined && (low(a) ?? -1) >= 0 && (low(b) ?? -1) >= 0) {
			if (stays_in_range("up", "+", a, b, status, before)) {
				decl.range_lower = low(a)! + low(b)!;
			}
		}
	}

	// Anything else that adds up (`lo + (hi - lo) / 2`, `y * w + x`): how it
	// compares with the names it is made of, and with what bounds those.
	if (value.node_type === "op" && !is_shifted_name(value as OperationNode)) {
		if (is_int_type(decl.type?.name ?? "") && !names_in(value).has(var_name)) {
			const found = proved_bounds(value, var_name, status);
			apply_return_bounds_to_var(var_name, found, status);
			if (found.lower_inclusive.includes("0")) decl.range_lower ??= 0;
		}
	}

	// 5) Variable-to-variable: `var int x = y` / `x = y` — copy y's
	//    flow-sensitive bounds onto x. This lets `if y > 0 { x = y }`
	//    propagate y's lower bound onto x so subsequent uses of x carry
	//    the bound (e.g. proving `x >= 0` for `Array.with(0, x)`).
	if (value.node_type === "value") {
		const vn = value as ValueNode;
		if (!/^[+-]?\d+$/.test(vn.value)) {
			const src = status.values.findLast((v) => v.name === vn.value);
			if (src) {
				if (decl.range_lower === undefined && src.range_lower !== undefined)
					decl.range_lower = src.range_lower;
				if (decl.range_upper === undefined && src.range_upper !== undefined)
					decl.range_upper = src.range_upper;
				if (!decl.lower_bound_exprs?.length && src.lower_bound_exprs?.length)
					decl.lower_bound_exprs = src.lower_bound_exprs.slice();
				if (!decl.upper_bound_exprs?.length && src.upper_bound_exprs?.length)
					decl.upper_bound_exprs = src.upper_bound_exprs.slice();
				if (!decl.lower_bound_inclusive_exprs?.length && src.lower_bound_inclusive_exprs?.length)
					decl.lower_bound_inclusive_exprs = src.lower_bound_inclusive_exprs.slice();
				if (!decl.upper_bound_inclusive_exprs?.length && src.upper_bound_inclusive_exprs?.length)
					decl.upper_bound_inclusive_exprs = src.upper_bound_inclusive_exprs.slice();
				if (!decl.lower_bound_expr && src.lower_bound_expr)
					decl.lower_bound_expr = src.lower_bound_expr;
				if (!decl.upper_bound_expr && src.upper_bound_expr)
					decl.upper_bound_expr = src.upper_bound_expr;
			}
		}
	}
}

/** `i + 1`, `2 + k`: the operand's own bounds, shifted, say all there is. */
function is_shifted_name({ op, left_value, right_value }: OperationNode): boolean {
	if (op !== "+" && op !== "-") return false;
	const is_literal = (n: BaseNode) => int_literal(n) !== undefined;
	return (
		(is_literal(right_value) && left_value.node_type === "value") ||
		(is_literal(left_value) && right_value.node_type === "value")
	);
}

function names_in(node: BaseNode, names = new Set<string>()): Set<string> {
	if (node.node_type === "value") names.add((node as ValueNode).value);
	for (const child of child_nodes(node)) names_in(child, names);
	return names;
}

export function int_literal(node: BaseNode): number | undefined {
	if (node.node_type === "value") {
		const vn = node as ValueNode;
		if (/^[+-]?\d+$/.test(vn.value)) return parseInt(vn.value, 10);
	}
	return undefined;
}

/**
 * Resolve a bound expression to a numeric interval {lower, upper} (upper is
 * EXCLUSIVE) when it can be determined statically. Handles literals, const
 * variables, array lengths (`arr.length` for fixed-size arrays), and simple
 * arithmetic (`a + c`, `a - c`) where `a` resolves numerically. Returns
 * undefined when the value isn't known. This powers the numeric half of the
 * bounds verifier so that offsets like `arr.at(i - 1)` can be proven safe.
 */
export function numeric_interval(
	node: BaseNode | undefined,
	status: CheckStatus,
): { lower: number; upper: number } | undefined {
	if (!node) return undefined;
	if (node.node_type === "value") {
		const vn = node as ValueNode;
		if (/^[+-]?\d+$/.test(vn.value))
			return { lower: parseInt(vn.value, 10), upper: parseInt(vn.value, 10) + 1 };
		const decl = status.values.findLast((v) => v.name === vn.value);
		if (decl?.const_value !== undefined && typeof decl.const_value === "number") {
			return { lower: decl.const_value, upper: decl.const_value + 1 };
		}
		// a variable that itself has a known numeric range
		if (decl?.range_lower !== undefined && decl.range_upper !== undefined) {
			return { lower: decl.range_lower, upper: decl.range_upper };
		}
		// a variable aliasing `arr.length` / `arr.length()` — resolve to the
		// aliased target's length.
		if (decl?.alias_of) {
			const alias_base = decl.alias_of.split(".")[0];
			const base = status.values.findLast((v) => v.name === alias_base);
			if (base?.type?.is_array && base.type.length) {
				const len = int_literal(base.type.length as BaseNode);
				if (len !== undefined) return { lower: len, upper: len + 1 };
			}
		}
		return undefined;
	}
	if (node.node_type === "access") {
		const access = node as AccessNode;
		if (access.access.node_type === "access_field") {
			const field = access.access as AccessFieldNode;
			// An exact path fact (`if arr.length == 3`, a fresh `List()`, an
			// `out: self.cap = n` effect) takes precedence over the static
			// type length, which may be unknown for `Array.with(...)` arrays.
			// Tried under the path as written (a synthetic `self` carries the
			// caller's facts renamed to `self.…`), then through an alias.
			const written = access_path_string(access);
			if (written) {
				const exact = known_path_value(written, status);
				if (exact !== undefined) return { lower: exact, upper: exact + 1 };
				const root = status.values.findLast((v) => v.name === written.split(".")[0]);
				if (root?.alias_of) {
					const via = `${root.alias_of}${written.slice(root.name.length)}`;
					const aliased = known_path_value(via, status);
					if (aliased !== undefined) return { lower: aliased, upper: aliased + 1 };
				}
			}
			if (field.name === "length" || field.name === "count") {
				if (access.target.node_type === "value") {
					const vn = access.target as ValueNode;
					let decl = status.values.findLast((v) => v.name === vn.value);
					// Follow an alias (e.g. `self` → the caller's receiver
					// `bodies`) so a generic `self.length` resolves to the
					// concrete array's length.
					if (decl?.alias_of) {
						const base_name = decl.alias_of.split(".")[0];
						const aliased = status.values.findLast((v) => v.name === base_name);
						if (aliased && (!decl.type?.is_array || !decl.type.length)) decl = aliased;
					}
					if (decl?.type?.is_array && decl.type.length) {
						const len = int_literal(decl.type.length as BaseNode);
						if (len !== undefined) return { lower: len, upper: len + 1 };
					}
				}
				// alias: `len` bound to `arr.length()` / `arr.length`
				const aliased = expr_to_string(node, status);
				if (aliased) {
					const base = status.values.findLast((v) => v.name === aliased.split(".")[0]);
					if (base?.alias_of) {
						const tgt = base.alias_of.split(".")[0];
						const tdecl = status.values.findLast((v) => v.name === tgt);
						if (tdecl?.type?.is_array && tdecl.type.length) {
							const len = int_literal(tdecl.type.length as BaseNode);
							if (len !== undefined) return { lower: len, upper: len + 1 };
						}
					}
				}
			} else if (field.name === "cap") {
				// Resolve `buf.cap` (or `self.cap` inside a method) to the
				// minimum known capacity from a recent grow/alloc. Returns
				// an interval [cap, cap+1) so callers can compare numerically.
				const target_path = expr_to_string(access.target, status);
				if (target_path) {
					const cap = lookup_buffer_cap(target_path, status);
					if (cap !== undefined) return { lower: cap, upper: cap + 1 };
					// Inside a struct method, buffer caps are keyed by the
					// callee's "self.X" path; resolve via the caller's alias.
					if (target_path.includes(".")) {
						const dot_idx = target_path.indexOf(".");
						const fallback = "self" + target_path.slice(dot_idx);
						if (fallback !== target_path) {
							const cap2 = lookup_buffer_cap(fallback, status);
							if (cap2 !== undefined) return { lower: cap2, upper: cap2 + 1 };
						}
					}
				}
			}
		}
		return undefined;
	}
	if (node.node_type === "op") {
		const op = node as OperationNode;
		if (op.op === "+" || op.op === "-") {
			if (!offset_stays_in_range(op, status)) return undefined;
			const a = numeric_interval(op.left_value, status);
			const b = int_literal(op.right_value);
			if (a && b !== undefined) {
				const d = op.op === "+" ? b : -b;
				return { lower: a.lower + d, upper: a.upper + d };
			}
			const a2 = int_literal(op.left_value);
			const c = numeric_interval(op.right_value, status);
			if (a2 !== undefined && c) {
				if (op.op === "-") {
					if (!Number.isFinite(c.lower) || !Number.isFinite(c.upper)) return undefined;
					return { lower: a2 - c.upper + 1, upper: a2 - c.lower + 1 };
				}
				return { lower: c.lower + a2, upper: c.upper + a2 };
			}
		}
	}
	return undefined;
}

/** Whether `op` orders floats: every such comparison with a NaN fails, so that
 *  one does says nothing. */
function compares_floats(op: OperationNode, status: CheckStatus): boolean {
	if (!["<", "<=", ">", ">="].includes(op.op)) return false;
	return [op.left_value, op.right_value].some((side) => {
		const type = side && type_from_value_node(side, status);
		return !!type?.name && !type.is_array && is_float_type(type.name);
	});
}

/** The comparison that holds when the keyed one fails. */
const OPPOSITE: Partial<Record<string, OperationNode["op"]>> = {
	"<": ">=",
	"<=": ">",
	">": "<=",
	">=": "<",
	"!=": "==",
};

/**
 * Whether a comparison has a field path on one side and no plain variable on
 * the other: a number, another path, or a difference (`v.length - base`).
 */
function compares_path(op: OperationNode): boolean {
	const sides = [op.left_value, op.right_value];
	return (
		sides.some((side) => side.node_type === "access") &&
		sides.every(
			(side) =>
				side.node_type === "access" ||
				int_literal(side) !== undefined ||
				(side.node_type === "op" && ["-", "*"].includes((side as OperationNode).op)),
		)
	);
}

/**
 * Apply the NEGATION of a comparison condition as bounds.
 *
 * Used in two places:
 *   - after a `while` loop (e.g. `while idx >= cap` ⇒ afterwards `idx < cap`);
 *   - after a guard-clause `if` whose body always exits (e.g.
 *     `if i < 0 || i >= list.length { return }` ⇒ the fall-through establishes
 *     `i >= 0 && i < list.length`).
 *
 * Single comparisons set a bound on the bare variable (negating the operator).
 * A disjunction `A || B` negates to `!A && !B`, so both negated facts hold and
 * each is applied (De Morgan). A conjunction `A && B` negates to `!A || !B` — a
 * disjunction where neither fact is individually guaranteed — so nothing sound
 * can be applied and it is skipped.
 *
 * `refine_numeric` additionally narrows the NUMERIC interval (`range_lower`/
 * `range_upper`) with the negated bound when it resolves at compile time —
 * the mirror of apply_bounds' guard narrowing, so a sentinel-initialized
 * loop-carried index (`var int i = -1`, reassigned from a load) reads as
 * provably `>= 0` after its `if i < 0 { return }` guard instead of carrying
 * the stale provably-negative range into the use site's constraint check.
 * Only the guard-clause caller enables it: there the negation holds on every
 * path reaching the code after (the body always exits). The while-loop and
 * `||` short-circuit callers keep the string-fact-only behavior (a break
 * exits without the condition being false; the short-circuit facts are
 * transient).
 */
export function apply_negated_bounds(
	condition: BaseNode,
	status: CheckStatus,
	refine_numeric = false,
	mirrored = false,
) {
	if (condition.node_type !== "op") return;
	const op = condition as OperationNode;
	if (op.op === "||") {
		apply_negated_bounds(op.left_value, status, refine_numeric);
		apply_negated_bounds(op.right_value, status, refine_numeric);
		return;
	}
	if (op.op === "&&") return;
	if (compares_floats(op, status)) return;
	// A path against a literal or another path (`xs.length < 3` failing, or
	// `xs.length != 3`): the code below keeps facts on plain variables only, so
	// record the opposite comparison the way a guard's body would.
	const opposite = OPPOSITE[op.op];
	if (refine_numeric && opposite && op.op !== "==" && compares_path(op)) {
		apply_bounds(
			new OperationNode(op.start, opposite, op.left_value, op.right_value, op.type),
			status,
		);
		return;
	}
	if (op.op !== "<" && op.op !== "<=" && op.op !== ">" && op.op !== ">=") {
		// Zero-equality guards — GUARD-CLAUSE callers only (refine_numeric:
		// the body always exits, so the fall-through path is exclusively the
		// condition's negation). After a NON-exiting if, `n == 0` holds on
		// only one of two reachable paths and must not be recorded.
		//   if n == 0 { return }  → the code after knows n != 0 (the divisor
		//     contract's fact shape, mirroring apply_bounds' `n != 0` case)
		//   if n != 0 { return }  → the code after knows n == 0 — pinned to
		//     the singleton interval [0, 1), which the evaluator reads as a
		//     literal.
		if (op.op === "==") tighten_unequal(op, status);
		if (!refine_numeric || (op.op !== "==" && op.op !== "!=")) return;
		const is_zero_lit = (x: BaseNode): boolean =>
			x.node_type === "value" && /^[+-]?0+$/.test((x as ValueNode).value);
		const as_path = (x: BaseNode): string | undefined => {
			if (x.node_type === "value") {
				const v = (x as ValueNode).value;
				return /^[A-Za-z_][\w.]*$/.test(v) ? v : undefined;
			}
			if (x.node_type === "access") return expr_to_string(x, status);
			return undefined;
		};
		let path: string | undefined;
		if (is_zero_lit(op.left_value)) path = as_path(op.right_value);
		else if (is_zero_lit(op.right_value)) path = as_path(op.left_value);
		if (!path) return;
		const var_decl = status.values.findLast((v) => v.name === path.split(".")[0]);
		if (!var_decl) return;
		if (op.op === "==") {
			if (!var_decl.nonzero_exprs) var_decl.nonzero_exprs = [];
			if (!var_decl.nonzero_exprs.includes(path)) var_decl.nonzero_exprs.push(path);
			raise_floor_past_zero(path, var_decl, op.start, status);
		} else {
			var_decl.range_lower = 0;
			var_decl.range_upper = 1;
		}
		return;
	}

	// With a plain name on both sides, the negation is a fact about each:
	// `s > e` failing leaves `s <= e`, which is also `e >= s`. Record it from
	// the right-hand side too (and a literal on the left, `0 > x`, still
	// reaches `x` this way).
	if (!mirrored && op.left_value.node_type === "value" && op.right_value.node_type === "value") {
		const flipped = flip_comparison(op.op);
		const swapped = new OperationNode(op.start, flipped, op.right_value, op.left_value, op.type);
		apply_negated_bounds(swapped, status, refine_numeric, true);
	}

	// A sum against a limit (`base + words > v.length` failing).
	const negated = op.op === "<" ? ">=" : op.op === "<=" ? ">" : op.op === ">" ? "<=" : "<";
	if (record_sum_bound(negated, op.left_value, op.right_value, status)) return;

	// Determine the variable and the expression it's compared against
	let var_name: string | undefined;
	let expr: string | undefined;
	let expr_node: BaseNode | undefined;
	if (op.left_value.node_type === "value") {
		var_name = (op.left_value as ValueNode).value;
		expr = expr_to_string(op.right_value, status);
		expr_node = op.right_value;
	} else if (op.right_value.node_type === "value") {
		var_name = (op.right_value as ValueNode).value;
		expr = expr_to_string(op.left_value, status);
		expr_node = op.left_value;
	}
	if (!var_name || !expr) return;
	if (expr_node && !offset_stays_in_range(expr_node, status)) return;

	const var_decl = status.values.findLast((v) => v.name === var_name);
	if (!var_decl) return;

	// Negate the operator: while(x < e) → after: x >= e (lower bound)
	//                   while(x >= e) → after: x < e (upper bound)
	// We need to be careful about which side the variable is on.
	const left_is_var = op.left_value.node_type === "value";
	// Compute the negated relation from the variable's perspective
	let rel: "<" | "<=" | ">" | ">=";
	if (left_is_var) {
		// var OP expr  →  negate(OP): < → >=, <= → >, > → <=, >= → <
		rel = op.op === "<" ? ">=" : op.op === "<=" ? ">" : op.op === ">" ? "<=" : "<";
	} else {
		// expr OP var  →  flip then negate
		// var originally was on the right; from var's perspective op is flipped
		const flipped = flip_comparison(op.op);
		rel = flipped === "<" ? ">=" : flipped === "<=" ? ">" : flipped === ">" ? "<=" : "<";
	}

	// Numeric range refinement (the mirror of apply_bounds' guard narrowing):
	// `if x < 0 { return }` leaves `x >= 0` holding, so raise range_lower;
	// `x >= cap` leaves `x < cap`, so lower range_upper. Without this the
	// numeric interval keeps a stale pre-guard value (a `-1` sentinel merged
	// through a loop-carried reassignment) and the constraint evaluator
	// answers PROVABLY FALSE at the guarded use — a hard rejection that
	// bypasses the inside-core trust carve-out — instead of provable-true.
	// Enabled only where the negation holds unconditionally (the guard-clause
	// caller: the body always exits, so only the fall-through path reaches
	// the code after). The bound must resolve to a compile-time interval.
	if (refine_numeric && expr_node) {
		const num = numeric_interval(expr_node, status);
		if (num) {
			if (rel === "<") {
				const hi = num.upper - 1;
				if (var_decl.range_upper === undefined || hi < var_decl.range_upper)
					var_decl.range_upper = hi;
			} else if (rel === "<=") {
				const hi = num.upper;
				if (var_decl.range_upper === undefined || hi < var_decl.range_upper)
					var_decl.range_upper = hi;
			} else if (rel === ">") {
				const lo = num.lower + 1;
				if (var_decl.range_lower === undefined || lo > var_decl.range_lower)
					var_decl.range_lower = lo;
			} else {
				if (var_decl.range_lower === undefined || num.lower > var_decl.range_lower)
					var_decl.range_lower = num.lower;
			}
		}
	}

	mirror_onto_path(var_name, rel, expr, status);

	if (rel === "<" || rel === "<=") {
		if (rel === "<=") {
			if (!var_decl.upper_bound_inclusive_exprs) var_decl.upper_bound_inclusive_exprs = [];
			if (!var_decl.upper_bound_inclusive_exprs.includes(expr)) {
				var_decl.upper_bound_inclusive_exprs.push(expr);
			}
			var_decl.upper_bound_expr = expr;
			return;
		}
		if (!var_decl.upper_bound_exprs) var_decl.upper_bound_exprs = [];
		if (!var_decl.upper_bound_inclusive_exprs) var_decl.upper_bound_inclusive_exprs = [];
		if (!var_decl.upper_bound_exprs.includes(expr)) {
			var_decl.upper_bound_exprs.push(expr);
		}
		var_decl.upper_bound_expr = expr;
	} else {
		if (!var_decl.lower_bound_exprs) var_decl.lower_bound_exprs = [];
		if (!var_decl.lower_bound_inclusive_exprs) var_decl.lower_bound_inclusive_exprs = [];
		if (rel === ">=") {
			if (!var_decl.lower_bound_inclusive_exprs.includes(expr)) {
				var_decl.lower_bound_inclusive_exprs.push(expr);
			}
		} else {
			if (!var_decl.lower_bound_exprs.includes(expr)) {
				var_decl.lower_bound_exprs.push(expr);
			}
		}
		var_decl.lower_bound_expr = expr;
	}
}

/** `i < xs.length` also says `xs.length > i`: record it with the path's own facts. */
function mirror_onto_path(name: string, rel: string, path: string, status: CheckStatus) {
	if (!/^[A-Za-z_]\w*$/.test(name) || !/^[A-Za-z_]\w*(\.\w+)+$/.test(path)) return;
	const root = status.values.findLast((v) => v.name === path.split(".")[0]);
	if (!root) return;
	const entry: PathBounds = { ...root.path_bounds?.get(path) };
	const list = (
		{ "<": "lower", "<=": "lower_inclusive", ">": "upper", ">=": "upper_inclusive" } as const
	)[rel as "<" | "<=" | ">" | ">="];
	if (entry[list]?.includes(name)) return;
	entry[list] = [...(entry[list] ?? []), name];
	root.path_bounds = new Map(root.path_bounds).set(path, entry);
}

/**
 * Record that the buffer at `path` (e.g. "buf", "self.items") has had a
 * grow/alloc call ensuring its capacity is at least `min_cap`. Takes the max
 * with any existing value (grow_monotonic invariant).
 *
 * The fact is a lower bound on `<path>.cap` in the base variable's path
 * facts, so it lives and dies with them: a reassignment of the variable (or
 * of a field on the path) drops it, a shadowing declaration doesn't see it,
 * and an if/else or loop keeps it only where every path recorded it.
 */
export function record_buffer_cap(path: string, min_cap: number, status: CheckStatus) {
	const base = status.values.findLast((v) => v.name === path.split(".")[0]);
	if (!base) return;
	const key = `${path}.cap`;
	const entry = base.path_bounds?.get(key);
	if (entry?.range_lower !== undefined && entry.range_lower >= min_cap) return;
	const map = new Map(base.path_bounds ?? []);
	const keep_upper = entry?.range_upper !== undefined && entry.range_upper > min_cap;
	map.set(key, {
		...entry,
		range_lower: min_cap,
		range_upper: keep_upper ? entry!.range_upper : undefined,
	});
	base.path_bounds = map;
}

/**
 * Look up the minimum known capacity for a buffer at `path`.
 * Returns undefined if no grow/alloc has been recorded.
 */
export function lookup_buffer_cap(path: string, status: CheckStatus): number | undefined {
	const base = status.values.findLast((v) => v.name === path.split(".")[0]);
	return base?.path_bounds?.get(`${path}.cap`)?.range_lower;
}

/**
 * Record the EXACT count of an `Enumerable<T>` conformer (enumerable.ts:
 * `List`, `StableList`, `LinkedList`, any user conformer whose `at` is
 * bounded by a count field) declared from its no-argument constructor
 * (`var x = List<int>()` — the count field holds its default, here 0).
 * The fact is then maintained exactly by the declared length effects
 * (apply_length_effects) and cleared by anything else that can touch
 * the receiver. No-op for every other initializer.
 */
export function record_fresh_list_length(
	name: string,
	value: BaseNode | undefined,
	status: CheckStatus,
) {
	if (!value || value.node_type !== "func_call") return;
	const call = value as FunctionCallNode;
	if ((call.params?.length ?? 0) !== 0) return;
	const decl = status.values.findLast((v) => v.name === name);
	if (!decl) return;
	// An Enumerable conformer (enumerable.ts) starts with its count
	// field at the field's own literal default.
	const shape = enumerable_shape_of(decl.type, status);
	if (!shape) return;
	const init = shape.struct.fields.find((f) => f.name === shape.count_field)?.value;
	const start = init?.node_type === "value" ? Number((init as ValueNode).value) : NaN;
	if (!Number.isInteger(start)) return;
	// Locals only: a GLOBAL's exact length is not maintained across opaque
	// callee boundaries (any function may pop it without the caller's flow
	// knowing) — globals keep today's guard-derived facts.
	if (decl.is_global) return;
	// The constructor call may already carry its monomorphized name
	// (`List_int`) while the declared type keeps the generic spelling
	// (`List` with type_args) — either identity matches.
	if (call.name !== decl.type.name && call.name !== mono_type_name(decl.type)) return;
	set_known_path_value(decl, `${name}.${shape.count_field}`, start);
}

/**
 * The exact value recorded for an access path (`xs.length`,
 * `self.items.count`, `buf.cap`): a one-value range on the base
 * variable's path facts. Undefined when the path's value isn't pinned.
 */
export function known_path_value(path: string, status: CheckStatus): number | undefined {
	const base = status.values.findLast((v) => v.name === path.split(".")[0]);
	const entry = base?.path_bounds?.get(path);
	if (entry?.range_lower === undefined || entry.range_upper !== entry.range_lower + 1) {
		return undefined;
	}
	return entry.range_lower;
}

/**
 * Pin `path` (rooted at `decl`) to exactly `value`. Other facts on the path
 * stay: they were true before and the new fact only narrows them. The entry
 * is replaced, not mutated, so snapshots and cloned statuses keep theirs.
 */
export function set_known_path_value(decl: StackValue, path: string, value: number) {
	const map = new Map(decl.path_bounds ?? []);
	map.set(path, { ...map.get(path), range_lower: value, range_upper: value + 1 });
	decl.path_bounds = map;
}

/** Forget an exact value on `path` (rooted at `decl`), keeping its other facts. */
export function forget_known_path_value(decl: StackValue, path: string) {
	const entry = decl.path_bounds?.get(path);
	if (entry?.range_lower === undefined || entry.range_upper !== entry.range_lower + 1) return;
	const map = new Map(decl.path_bounds);
	map.set(path, { ...entry, range_lower: undefined, range_upper: undefined });
	decl.path_bounds = map;
}

/** `a.b.c` for an access chain of plain field reads on a variable. */
function access_path_string(node: BaseNode): string | undefined {
	if (node.node_type === "value") {
		const v = (node as ValueNode).value;
		return /^[A-Za-z_]\w*$/.test(v) ? v : undefined;
	}
	if (node.node_type !== "access") return undefined;
	const access = node as AccessNode;
	if (access.access.node_type !== "access_field") return undefined;
	const target = access_path_string(access.target);
	return target && `${target}.${(access.access as AccessFieldNode).name}`;
}

/**
 * Shift every literal lower bound by `k` (dropping floors that fall below
 * zero); symbolic entries survive a growth (k >= 0) and die on a shrink —
 * they cannot be shifted. One declared `+= k` / `-= k` length effect.
 */
function shift_lower_bounds(arr: string[] | undefined, k: number): string[] | undefined {
	if (!arr || k === 0) return arr;
	const out: string[] = [];
	for (const e of arr) {
		if (/^-?\d+$/.test(e)) {
			const v = parseInt(e, 10) + k;
			if (v >= 0) out.push(String(v));
		} else if (k > 0) {
			out.push(e);
		}
	}
	return out.length > 0 ? out : undefined;
}

/**
 * Apply one change to the facts on `path`'s integer `field` (`xs.length`,
 * `self.items.count`, `bag.extent`). `k` is a declared floor shift: the
 * field ends at least k above where it started, and may end anywhere
 * higher (undefined = it may change by any amount: every fact dies).
 * `set_to` is a declared new value.
 *
 * - The field's own lower bounds shift by k (symbolic ones die on a
 *   shrink); its upper bounds die, since a floor never caps growth.
 * - Other values' facts against the field: lower bounds (`n >= xs.length`)
 *   die, since the field may grow; upper bounds (`i < xs.length - 1`) move
 *   by a declared shrink (`i < xs.length`), and die on an unknown one.
 * - Snapshot aliases (`var n = xs.length`) stop standing for the field
 *   (their own facts about the old value stay).
 *
 * An exact value is a one-value range on the path's own facts, so the
 * shift above turns it into a floor. A bare container variable also keeps
 * guard bounds on the variable itself (the evaluator reads them as
 * `.length` / `.count`), so those are touched for `length` / `count` on a
 * bare receiver. A declared exact value is kept for locals only: a
 * global's can change behind the caller's back.
 */
function change_field(
	path: string,
	field: string,
	k: number | undefined,
	status: CheckStatus,
	set_to?: { literal?: number; expr?: string },
) {
	const dotted = path.includes(".");
	const decl = status.values.findLast((v) => v.name === (dotted ? path.split(".")[0] : path));
	if (!decl) return;
	const on_decl = !dotted && (field === "length" || field === "count");
	const len_path = `${path}.${field}`;
	const prior = decl.is_global ? undefined : known_path_value(len_path, status);

	const shift = (arr?: string[]) => (k === undefined ? undefined : shift_lower_bounds(arr, k));
	const lower_range = (r: number | undefined) =>
		k === undefined || r === undefined ? undefined : r + k >= 1 ? r + k : undefined;
	if (on_decl) {
		decl.lower_bound_exprs = shift(decl.lower_bound_exprs);
		decl.lower_bound_inclusive_exprs = shift(decl.lower_bound_inclusive_exprs);
		decl.lower_bound_expr = undefined;
		decl.range_lower = lower_range(decl.range_lower);
		decl.upper_bound_exprs = undefined;
		decl.upper_bound_inclusive_exprs = undefined;
		decl.upper_bound_expr = undefined;
		decl.range_upper = undefined;
	}
	const pb = decl.path_bounds?.get(len_path);
	if (pb) {
		const map = new Map(decl.path_bounds);
		map.set(len_path, {
			lower: shift(pb.lower),
			lower_inclusive: shift(pb.lower_inclusive),
			range_lower: lower_range(pb.range_lower),
		});
		decl.path_bounds = map;
	}
	invalidate_token_facts(len_path, status, k !== undefined && k >= 0, k !== undefined ? -k : 0);
	// `!= 0` survives growth only from above zero: -1 may grow to 0.
	if (!(k !== undefined && k >= 0 && is_never_negative(len_path, status))) {
		decl.nonzero_exprs = decl.nonzero_exprs?.filter((e) => e !== len_path);
	}
	// A snapshot (`const n = xs.length`) still holds the OLD value: its own
	// facts stay true of it, but it no longer equals the field, so the link
	// that lets its facts stand for the field's is cut.
	for (const v of status.values) {
		if (v.alias_of?.split(" ")[0] === len_path) v.alias_of = undefined;
	}

	if (set_to?.literal !== undefined && !decl.is_global) {
		set_known_path_value(decl, len_path, Math.max(0, set_to.literal));
		return;
	}
	const floor =
		set_to?.literal ??
		set_to?.expr ??
		(prior !== undefined && k !== undefined ? prior + k : undefined);
	if (floor === undefined) return;
	const bound = typeof floor === "number" ? String(Math.max(0, floor)) : floor;
	apply_bounds(new OperationNode(0, ">=", string_to_node(len_path), string_to_node(bound)), status);
	if (set_to) {
		apply_bounds(
			new OperationNode(0, "<=", string_to_node(len_path), string_to_node(bound)),
			status,
		);
		// The field now EQUALS `bound`: whatever was bounded by it is
		// bounded by the field too (`i < n` gives `i < xs.length`).
		if (typeof floor === "string") {
			for (const v of status.values) {
				if (v.upper_bound_exprs?.includes(bound) && !v.upper_bound_exprs.includes(len_path)) {
					v.upper_bound_exprs = [...v.upper_bound_exprs, len_path];
				}
				if (
					v.upper_bound_inclusive_exprs?.includes(bound) &&
					!v.upper_bound_inclusive_exprs.includes(len_path)
				) {
					v.upper_bound_inclusive_exprs = [...v.upper_bound_inclusive_exprs, len_path];
				}
			}
		}
	}
}

/**
 * Model a call's effect on the length facts of its receiver and `ref`
 * arguments, from the callee's DECLARED effects (`out: self.length += 1`,
 * `out T: self.length -= 1`, `out: self.length = n`,
 * `out: xs.length -= 1` on a `ref` parameter):
 *
 * - `+= k` / `-= k` promise a floor (after >= before + k): every lower
 *   bound derived before the call shifts by k, an exact length becomes a
 *   floor, and a shrink kills symbolic and others' facts.
 * - `= e` replaces every fact with the new value (exact for a literal).
 * - An effect speaks only for the field it names. The call may change every other
 *   field of a `ref self` / `ref` argument by any amount, so what is known of those
 *   dies, except of `const` and `readonly` ones (see unchanged_fields).
 */
export function apply_length_effects(
	func: {
		params: {
			name?: string;
			is_self_param?: boolean;
			is_ref?: boolean;
			type: { is_ref?: boolean };
		}[];
		length_effects?: import("../../nodes/AssignmentNode.ts").default[];
		statements?: BaseNode[];
	},
	self_path: string | undefined,
	args: BaseNode[],
	self_offset: number,
	status: CheckStatus,
	call?: { length_changes?: LengthChange[] },
) {
	const changes: LengthChange[] = [];
	// Parameter name → the caller's path for that parameter (the receiver,
	// or a named argument), and → the argument node for amount substitution.
	const param_paths = new Map<string, string>();
	const param_args = new Map<string, BaseNode>();
	const ref_params: string[] = [];
	const self_param = func.params[0]?.is_self_param ? func.params[0] : undefined;
	if (self_param && self_path && self_path !== "?") {
		param_paths.set("self", self_path);
		param_args.set("self", path_to_node(self_path));
		if (self_param.is_ref || self_param.type?.is_ref) ref_params.push("self");
	}
	for (let i = 0; i < args.length; i++) {
		const fp = func.params[i + self_offset];
		if (!fp?.name) continue;
		param_args.set(fp.name, args[i]);
		const arg = args[i];
		if (arg.node_type !== "value" && arg.node_type !== "access") continue;
		const arg_path = expr_to_string(arg, status);
		if (!arg_path || !/^[A-Za-z_][\w.]*$/.test(arg_path)) continue;
		param_paths.set(fp.name, arg_path);
		if (fp.is_ref || fp.type?.is_ref) ref_params.push(fp.name);
	}

	const declared: string[] = [];
	for (const effect of func.length_effects ?? []) {
		const lhs = expr_to_string(effect.left_value);
		if (!lhs) continue;
		const dot = lhs.lastIndexOf(".");
		const root = lhs.slice(0, dot);
		const field = lhs.slice(dot + 1);
		// A declared effect on a field path of a parameter (`self.items.length`)
		// maps the leading parameter name onto the caller's path.
		const head = root.split(".")[0];
		const base = param_paths.get(head);
		if (!base) continue;
		const path = base + root.slice(head.length);
		const amount = substitute_constraint(effect.right_value, "_return", param_args);
		const lit = int_literal(amount) ?? numeric_point(amount, status);
		const len_path = `${path}.${field}`;
		declared.push(len_path);
		if (effect.operator === undefined) {
			const expr = lit === undefined ? expr_to_string(amount, status) : undefined;
			change_field(path, field, undefined, status, { literal: lit, expr });
			changes.push({
				path: len_path,
				set: lit !== undefined ? String(lit) : expr,
				// A literal argument, not a value read from the (possibly
				// narrower) facts: a loop invariant may rest on it.
				literal: int_literal(amount) !== undefined || undefined,
			});
		} else if (lit === undefined) {
			change_field(path, field, undefined, status);
			changes.push({ path: len_path });
		} else {
			const k = effect.operator === "-=" ? -lit : lit;
			change_field(path, field, k, status);
			changes.push({ path: len_path, k });
		}
	}

	for (const name of ref_params) {
		const path = param_paths.get(name)!;
		const under = field_paths_under(path, status);
		// The enclosing function's own declared targets matter to its body
		// check (check_length_effects) even when no fact mentions them.
		const targets = (status.current_function?.length_effects ?? [])
			.map((e) => expr_to_string(e.left_value))
			.filter((t): t is string => !!t);
		const kept = unchanged_fields(path, [...under, ...targets], status);
		for (const field of declared) kept.add(field);
		// `ref b.n`: the callee may set the field itself.
		if (name !== "self" && path.includes(".") && field_kind(path, status) !== undefined) {
			under.add(path);
		}
		for (const len_path of under) {
			if (kept.has(len_path)) continue;
			const dot = len_path.lastIndexOf(".");
			change_field(len_path.slice(0, dot), len_path.slice(dot + 1), undefined, status);
		}
		changes.push({ path, under: true, kept: [...kept] });
	}
	if (call) call.length_changes = changes.length > 0 ? changes : undefined;
}

/**
 * What one call did to a caller-side length path, stamped on the call node
 * for the body check of declared effects (check_length_effects): `k` is a
 * declared floor shift, `set` a declared new value, neither an unknown
 * change, and `under` an undeclared mutation of everything under `path`.
 */
export type LengthChange = {
	path: string;
	k?: number;
	set?: string;
	/** For `set`: the new value is a literal in the source. */
	literal?: boolean;
	under?: boolean;
	/** For `under`: the paths the call provably leaves alone. */
	kept?: string[];
};

/**
 * Every field path under `path` that some fact mentions (`bag.extent`,
 * `bag.items.length`), plus the receiver's own `length` / `count`: what an
 * undeclared mutator of `path` may have changed.
 */
function field_paths_under(path: string, status: CheckStatus): Set<string> {
	const out = new Set([`${path}.length`, `${path}.count`]);
	const escaped = path.replace(/[.]/g, "\\.");
	const re = new RegExp(`\\b${escaped}(?:\\.\\w+)+`, "g");
	const scan = (arr?: (string | undefined)[]) => {
		for (const e of arr ?? []) if (e) for (const m of e.matchAll(re)) out.add(m[0]);
	};
	for (const v of status.values) {
		scan(v.upper_bound_exprs);
		scan(v.upper_bound_inclusive_exprs);
		scan(v.lower_bound_exprs);
		scan(v.lower_bound_inclusive_exprs);
		scan([v.upper_bound_expr, v.lower_bound_expr, v.alias_of]);
		scan(v.nonzero_exprs);
		if (v.path_bounds) scan([...v.path_bounds.keys()]);
	}
	// A const field never changes after construction; a missing field has
	// nothing to lose.
	for (const p of [...out]) {
		const kind = field_kind(p, status);
		if (kind === "const" || kind === "none") out.delete(p);
	}
	return out;
}

/**
 * The field paths under `path` (among `candidates`) that an undeclared
 * call leaves alone: const fields, which never change after construction,
 * and readonly fields, which a function may change only by declaring it
 * (`out: self.size = 0`; check_readonly_writes enforces that). Decided from
 * the signature alone: the callee's body is never consulted.
 */
function unchanged_fields(
	path: string,
	candidates: Iterable<string>,
	status: CheckStatus,
): Set<string> {
	const out = new Set<string>();
	for (const p of candidates) {
		if (!p.startsWith(`${path}.`)) continue;
		const kind = field_kind(p, status);
		const direct = !p.slice(path.length + 1).includes(".");
		if (kind === "const" || (kind === "readonly" && direct)) out.add(p);
	}
	return out;
}

type StructLike = {
	name: string;
	fields: DeclarationNode[];
};

export function find_struct(
	type: import("../../nodes/Type.ts").default | undefined,
	status: CheckStatus,
): StructLike | undefined {
	if (!type) return undefined;
	return (
		(type.is_array ? structs_named(status.structs, "Array").at(0) : undefined) ??
		structs_named(status.structs, type.name).at(0) ??
		// (Its fields' constraints hold for every type that conforms.)
		status.traits.find((t) => t.name === type.name) ??
		(type.type_args?.length ? structs_named(status.structs, mono_type_name(type)).at(0) : undefined)
	);
}

/** The least and greatest a number can be, where either is known. */
interface NumberRange {
	lower?: number;
	upper?: number;
	/** Declared `!= 0`. */
	is_nonzero?: boolean;
}

/**
 * What the declaration of the field at `path` says of its value: `length >= 0`
 * holds for `xs.length` wherever it is read, since every write has to prove it.
 *
 * While a call's constraints are checked, its parameters are in scope beside the
 * caller's names, and a fact may be about either `self`: both have to say it.
 */
export function declared_range(path: string, status: CheckStatus): NumberRange {
	const [root, ...names] = path.split(".");
	if (!names.length) return {};
	const ranges = status.values
		.filter((v) => v.name === root)
		.map((v) => range_of_field(v.type, names, status));
	if (!ranges.length) return {};
	const lowers = ranges.map((r) => r.lower ?? -Infinity);
	const uppers = ranges.map((r) => r.upper ?? Infinity);
	return {
		lower: finite(Math.min(...lowers)),
		upper: finite(Math.max(...uppers)),
		is_nonzero: ranges.every((r) => r.is_nonzero),
	};
}

/** The same for the field that `names` leads to from a value of type `type`. */
export function range_of_field(
	type: Type | undefined,
	names: string[],
	status: CheckStatus,
): NumberRange {
	// What the fields on the way say of it: `xs: xs.length > 0` for `r.xs.length`.
	const ranges: NumberRange[] = [];
	for (const [i, name] of names.entries()) {
		if (!type || type.is_nullable) return {};
		// (The length of a string or array is built in: it has no declaration to say so.)
		if (type.is_array || type.name === "string") {
			if (name !== "length" || i !== names.length - 1) return {};
			return both_ranges([...ranges, { lower: 0 }]);
		}
		const field = find_struct(type, status)?.fields.find((f) => f.name === name);
		if (!field) return {};
		if (i === names.length - 1) return both_ranges([...ranges, constrained_range(field)]);
		if (!status.owner_constraints_in_doubt) {
			ranges.push(range_in_constraint(field.constraint, names.slice(i).join(".")));
		}
		type = field.type;
	}
	return {};
}

/** The range of a number that every one of `ranges` is about. */
function both_ranges(ranges: NumberRange[]): NumberRange {
	const lower = Math.max(...ranges.map((r) => r.lower ?? -Infinity));
	const upper = Math.min(...ranges.map((r) => r.upper ?? Infinity));
	const is_nonzero = lower > 0 || upper < 0 || ranges.some((r) => r.is_nonzero);
	return { lower: finite(lower), upper: finite(upper), is_nonzero };
}

/** The parts of a field's constraint that compare it with a number. */
function constrained_range(field: DeclarationNode): NumberRange {
	const { type } = field;
	// (Of a field that may be null, this is the range of a value that isn't.)
	if (type?.is_array || (type?.name && !is_int_type(type.name))) return {};
	return range_in_constraint(field.constraint, field.name);
}

/** The parts of `constraint` that compare the integer at `path` with a number. */
function range_in_constraint(constraint: BaseNode | undefined, path: string): NumberRange {
	const range = { lower: -Infinity, upper: Infinity };
	let is_nonzero = false;
	const is_field = (node: BaseNode) => expr_to_string(node) === path;
	const visit = (node: BaseNode | undefined): void => {
		while (node?.node_type === "grouped") node = (node as unknown as { value: BaseNode }).value;
		if (node?.node_type !== "op") return;
		const { op, left_value, right_value } = node as OperationNode;
		if (op === "&&") {
			visit(left_value);
			visit(right_value);
			return;
		}
		if (!left_value || !right_value) return;
		const flipped = is_field(right_value);
		if (!flipped && !is_field(left_value)) return;
		const n = int_literal(flipped ? left_value : right_value);
		if (n === undefined || !Number.isSafeInteger(n)) return;
		const is = op === "==" ? op : /^[<>]=?$/.test(op) && flipped ? flip_comparison(op) : op;
		if (is === "!=" && n === 0) is_nonzero = true;
		if (is === ">" || is === ">=" || is === "==") {
			range.lower = Math.max(range.lower, is === ">" ? n + 1 : n);
		}
		if (is === "<" || is === "<=" || is === "==") {
			range.upper = Math.min(range.upper, is === "<" ? n - 1 : n);
		}
	};
	visit(constraint);
	is_nonzero ||= range.lower > 0 || range.upper < 0;
	return { lower: finite(range.lower), upper: finite(range.upper), is_nonzero };
}

function finite(n: number): number | undefined {
	return Number.isFinite(n) ? n : undefined;
}

/** Whether the field at `path` is declared to be at least zero. */
export function is_never_negative(path: string, status: CheckStatus): boolean {
	return (declared_range(path, status).lower ?? -1) >= 0;
}

/** Whether the field at `path` is declared not to be zero. */
export function is_never_zero(path: string, status: CheckStatus): boolean {
	return !!declared_range(path, status).is_nonzero;
}

/**
 * Whether what is at `path` is a library container, whose length counts things in
 * memory. (Both, where two values have the name: see `declared_range`.)
 */
export function is_container_path(path: string, status: CheckStatus): boolean {
	const [root, ...rest] = path.split(".");
	return status.values
		.filter((v) => v.name === root)
		.every((v) => {
			let type: Type | undefined = v.type;
			for (const name of rest) {
				type = find_struct(type, status)?.fields.find((f) => f.name === name)?.type;
			}
			const owner = find_struct(type, status) as
				| { is_library?: boolean; is_simple_type?: boolean }
				| undefined;
			// (None is found for an array or a view.)
			return !owner || !!owner.is_simple_type || !!owner.is_library;
		});
}

/** The struct a dotted path's value is an instance of. */
export function struct_at_path(path: string, status: CheckStatus): StructLike | undefined {
	const parts = path.split(".");
	let type = status.values.findLast((v) => v.name === parts[0])?.type;
	for (let i = 1; i < parts.length; i++) {
		type = find_struct(type, status)?.fields.find((f) => f.name === parts[i])?.type;
	}
	return find_struct(type, status);
}

/**
 * The readonly integer fields of the struct at `path` (`b.cap` for a
 * Buffer `b`): what replacing the value at `path` changes behind any fact
 * on them.
 */
export function readonly_int_fields_of(path: string, status: CheckStatus): string[] {
	const struct = struct_at_path(path, status);
	if (is_library_struct(struct)) return [];
	return (struct?.fields ?? [])
		.filter((f) => f.is_readonly && (!f.type?.name || is_int_type(f.type.name)))
		.map((f) => `${path}.${f.name}`);
}

/**
 * How the field at the end of a dotted path (`arr.length`, `b.s.extent`,
 * `self.items.cap`) may change: `const` (never after construction),
 * `readonly` (only through its own struct's methods, which declare it), `var`,
 * or `none` when the struct has no such field. undefined when the path's type
 * doesn't resolve to a struct.
 *
 * A library container's `readonly length` counts as `var`: a function that pushes
 * to a `ref List` needn't declare it, so a call that doesn't may have changed it.
 */
export function field_kind(
	path: string,
	status: CheckStatus,
): "const" | "readonly" | "var" | "none" | undefined {
	const field = field_at_path(path, status);
	if (!field) return field === null ? "none" : undefined;
	if (field.declaration === "const") return "const";
	if (!field.is_readonly) return "var";
	const owner = struct_at_path(path.slice(0, path.lastIndexOf(".")), status);
	return is_library_struct(owner) ? "var" : "readonly";
}

/** A buffer's `cap` is held to the rule: the library declares every change to it. */
function is_library_struct(struct: object | undefined): boolean {
	const { is_library, name, generic_name } = (struct ?? {}) as {
		is_library?: boolean;
		name?: string;
		generic_name?: string;
	};
	const is_buffer = ["Buffer", "HandleBuffer"].includes(generic_name ?? name ?? "");
	return !!is_library && !is_buffer;
}

/** The field a dotted path ends in; null if its struct has none by that name. */
export function field_at_path(
	path: string,
	status: CheckStatus,
): StructLike["fields"][number] | null | undefined {
	const parts = path.split(".");
	if (parts.length < 2) return undefined;
	let type = status.values.findLast((v) => v.name === parts[0])?.type;
	for (let i = 1; i < parts.length; i++) {
		if (!type) return undefined;
		const t = type;
		// `Array<T>` is lowered to an array-kind type of T (`int[]`): its
		// fields are Array's, whatever the element.
		if (t.is_array) {
			const array = structs_named(status.structs, "Array").at(0);
			if (!array || i !== parts.length - 1) return undefined;
			return array.fields.find((f) => f.name === parts[i]) ?? null;
		}
		const struct = find_struct(t, status);
		if (!struct) return undefined;
		const field = struct.fields.find((f) => f.name === parts[i]);
		if (!field || i === parts.length - 1) return field ?? null;
		type = field.type;
	}
	return undefined;
}

/** A numeric value pinned to one point (`var n = 2` / a const). */
function numeric_point(node: BaseNode, status: CheckStatus): number | undefined {
	const iv = numeric_interval(node, status);
	return iv && iv.upper === iv.lower + 1 ? iv.lower : undefined;
}

/**
 * After a loop: forget the facts on every field path the body changes —
 * through a call (its stamped length changes, or an undeclared `ref` call
 * on an owner) or a store. The body was checked once, from the pre-loop
 * facts, in a cloned status, so none of its changes reached the parent;
 * and any number of iterations may have run (a shrink compounds), so no
 * fact on a changed path survives.
 */
export function forget_loop_changed_paths(loop: BaseNode, status: CheckStatus) {
	const fields = new Set<string>();
	const owners: { path: string; kept: string[] }[] = [];
	const visit = (node: BaseNode) => {
		if (node.node_type === "func") return;
		for (const c of (node as { length_changes?: LengthChange[] }).length_changes ?? []) {
			if (c.under) owners.push({ path: c.path, kept: c.kept ?? [] });
			else fields.add(c.path);
		}
		if (node.node_type === "assign") {
			const lhs = expr_to_string(
				(node as import("../../nodes/AssignmentNode.ts").default).left_value,
			);
			if (lhs?.includes(".")) owners.push({ path: lhs, kept: [] });
		}
		for (const child of child_nodes(node)) visit(child);
	};
	for (const child of child_nodes(loop)) visit(child);
	for (const o of owners) {
		for (const p of field_paths_under(o.path, status)) if (!o.kept.includes(p)) fields.add(p);
		// A store to the field itself (`b.n = …`).
		if (field_kind(o.path, status) !== undefined) fields.add(o.path);
	}
	for (const f of fields) {
		const dot = f.lastIndexOf(".");
		if (dot > 0) change_field(f.slice(0, dot), f.slice(dot + 1), undefined, status);
	}
}

/**
 * Forget every fact on `path`'s own fields and those under it. With
 * `undeclared`, the change is one a callee's signature doesn't declare, so
 * the fields it would have to declare are left alone, as are the `declared` ones.
 */
export function forget_paths_under(
	path: string,
	status: CheckStatus,
	undeclared = false,
	declared: string[] = [],
) {
	const fields = field_paths_under(path, status);
	const kept = undeclared ? unchanged_fields(path, fields, status) : new Set<string>();
	for (const field of declared) kept.add(field);
	// `path` is itself a field a store replaces (`b.n = …`).
	if (field_kind(path, status) !== undefined) fields.add(path);
	for (const f of fields) {
		const dot = f.lastIndexOf(".");
		if (dot > 0 && !kept.has(f)) {
			change_field(f.slice(0, dot), f.slice(dot + 1), undefined, status);
		}
	}
}

/**
 * Whether an assignment can change what `binding` holds after it is first set.
 * A `ref` parameter, or a `ref` into a container, can be written without being
 * declared `var`.
 */
export function is_writable_binding(binding: StackValue): boolean {
	return (
		binding.declaration === "var" ||
		!!binding.type.is_ref ||
		!!binding.is_slot_borrow ||
		!!binding.is_ref_binding
	);
}

/** Whether `name` is a number, bool or string: its facts are about itself. */
function holds_plain_value(name: string, status: CheckStatus): boolean {
	const type = status.values.findLast((v) => v.name === name)?.type;
	return !!type && !type.is_array && (is_scalar_type(type.name) || type.name === "string");
}

/** A callee may have set `name`, a plain value, to anything. */
export function forget_scalar_facts(name: string, status: CheckStatus) {
	const decl = status.values.findLast((v) => v.name === name);
	if (!decl || !holds_plain_value(name, status)) return;
	decl.const_value = undefined;
	decl.range_lower = undefined;
	decl.range_upper = undefined;
	decl.upper_bound_expr = undefined;
	decl.lower_bound_expr = undefined;
	decl.upper_bound_exprs = undefined;
	decl.lower_bound_exprs = undefined;
	decl.upper_bound_inclusive_exprs = undefined;
	decl.lower_bound_inclusive_exprs = undefined;
	decl.path_bounds = undefined;
	decl.nonzero_exprs = undefined;
	decl.disjoint_with = undefined;
	decl.is_counter = undefined;
	decl.alias_of = undefined;
	decl.defined_as = undefined;
	forget_type_length(decl);
}

/**
 * `prev = mv curr`: `prev` is now the container `curr` was, so what was known
 * of `curr.length` (and any other field) holds of `prev.length`, on both sides
 * of a comparison.
 */
function carry_moved_facts(from: string, to: StackValue, status: CheckStatus) {
	const source = status.values.findLast((v) => v.name === from);
	if (!source || source === to || holds_plain_value(from, status)) return;
	const re = new RegExp(`(?<![\\w.])${from}(?=\\.)`, "g");
	const rename = (e: string) => e.replace(re, to.name);
	const renamed = (arr?: string[]) => arr?.map(rename);
	// Other variables' facts about the source's fields.
	const widened = (arr?: string[]) => {
		const extra = arr?.map(rename).filter((e) => !arr.includes(e));
		return extra?.length ? [...arr!, ...extra] : arr;
	};
	for (const v of status.values) {
		if (v === to) continue;
		v.upper_bound_exprs = widened(v.upper_bound_exprs);
		v.lower_bound_exprs = widened(v.lower_bound_exprs);
		v.upper_bound_inclusive_exprs = widened(v.upper_bound_inclusive_exprs);
		v.lower_bound_inclusive_exprs = widened(v.lower_bound_inclusive_exprs);
	}
	const map = new Map<string, PathBounds>();
	for (const [key, b] of source.path_bounds ?? []) {
		if (!key.startsWith(`${from}.`)) continue;
		map.set(rename(key), {
			upper: renamed(b.upper),
			lower: renamed(b.lower),
			upper_inclusive: renamed(b.upper_inclusive),
			lower_inclusive: renamed(b.lower_inclusive),
			range_lower: b.range_lower,
			range_upper: b.range_upper,
		});
	}
	if (map.size > 0) to.path_bounds = map;
	const length = known_type_length(source);
	if (length !== undefined) set_known_path_value(to, `${to.name}.length`, length);
}

/**
 * The length a string or heap array was made with, from its type: true until
 * the variable is assigned. (A fixed array's length is part of its type, and
 * assigning to it copies that many elements.)
 */
export function known_type_length(decl: StackValue): number | undefined {
	const type = decl.type;
	if (!type?.length) return undefined;
	const is_string = type.name === "string" && !type.is_array;
	if (!is_string && type.storage_kind !== "heap_array") return undefined;
	return int_literal(type.length);
}

/** Forget that length, on a type of its own: cloned statuses share the type. */
function forget_type_length(decl: StackValue) {
	if (known_type_length(decl) === undefined) return;
	decl.type = clone_type(decl.type);
	decl.type.length = undefined;
}

/** Keep only the facts on a field path that any amount of growth keeps. */
export function grow_field(path: string, status: CheckStatus) {
	const dot = path.lastIndexOf(".");
	change_field(path.slice(0, dot), path.slice(dot + 1), 0, status);
}

/** An exact field-path value held before a loop (see keep_loop_invariant_paths). */
export type ExactPath = { decl: StackValue; path: string; value: number };

/** The exact field-path values (`buf.cap == 8`) known before a loop. */
export function exact_paths_before_loop(status: CheckStatus): ExactPath[] {
	const out: ExactPath[] = [];
	for (const decl of status.values) {
		for (const path of decl.path_bounds?.keys() ?? []) {
			const value = known_path_value(path, status);
			if (value !== undefined && status.values.findLast((v) => v.name === decl.name) === decl) {
				out.push({ decl, path, value });
			}
		}
	}
	return out;
}

/**
 * After a loop's forgetting: restore an exact field-path value the loop
 * provably keeps. `before` holds at loop entry; when the body's end
 * (`body_status`) holds the same value again, it holds at every iteration's
 * head, so after the loop — by induction, as long as every write to the
 * path in the loop sets it from a literal and nothing leaves
 * the body early (`break` / `continue` skip the body's end). So a Buffer
 * the loop re-allocates to the same size keeps its capacity.
 */
export function keep_loop_invariant_paths(
	loop: BaseNode,
	before: ExactPath[],
	body_status: CheckStatus,
	status: CheckStatus,
) {
	const lost = before.filter((e) => known_path_value(e.path, status) !== e.value);
	if (!lost.length) return;
	const changes: LengthChange[] = [];
	const assigns: AssignmentNode[] = [];
	let leaves = false;
	const visit = (node: BaseNode, depth: number) => {
		if (node.node_type === "func") return;
		if (node.node_type === "break" || node.node_type === "continue") {
			// One in a nested loop leaves that loop, not this one.
			if (depth === 0) leaves = true;
		}
		changes.push(...((node as { length_changes?: LengthChange[] }).length_changes ?? []));
		if (node.node_type === "assign") {
			assigns.push(node as AssignmentNode);
		}
		const nested = node.node_type === "for" || node.node_type === "while";
		for (const child of child_nodes(node)) visit(child, nested ? depth + 1 : depth);
	};
	for (const child of child_nodes(loop)) visit(child, 0);
	if (leaves) return;
	const literal_call = (node: BaseNode): boolean =>
		node.node_type === "func_call" &&
		((node as FunctionCallNode).params ?? []).every((p) => int_literal(p) !== undefined);
	for (const e of lost) {
		const root = e.path.split(".")[0];
		// The body's view of the same variable (not a body-local shadow).
		const body_decl = body_status.values
			.slice(0, status.values.length)
			.findLast((v) => v.name === root);
		const at_end = body_decl?.path_bounds?.get(e.path);
		if (at_end?.range_lower !== e.value || at_end.range_upper !== e.value + 1) continue;
		const tainted =
			changes.some((c) => c.path === e.path && c.set !== undefined && !c.literal) ||
			assigns.some((a) => {
				const lhs = expr_to_string(a.left_value);
				if (!lhs) return true;
				if (lhs === root) return !literal_call(a.right_value);
				if (lhs === e.path)
					return a.operator !== undefined || int_literal(a.right_value) === undefined;
				return e.path.startsWith(lhs + ".");
			});
		if (tainted) continue;
		const decl = status.values.findLast((v) => v.name === root);
		if (decl === e.decl) set_known_path_value(decl, e.path, e.value);
	}
}

/**
 * After a loop: forget the pre-loop facts of every variable the loop
 * assigns. The body is checked once, from the pre-loop facts, in a cloned
 * status, so its assignments never reach the enclosing scope, which kept
 * `var best = -1` pinned at -1 after `while … { best = d }`. A later guard
 * (`if best < 0 { return }`) then proved nothing about the real value.
 * Neither the pre-loop value nor the body-end value is the post-loop value
 * in general (any number of iterations may have run), so the facts are
 * cleared; the loop condition's negation is applied afterwards as before.
 * A variable the loop only moves one way keeps the facts that direction
 * preserves: `start += 1` keeps `start >= 0`, `end -= 1` keeps
 * `end <= self.length`.
 */
export function forget_loop_assigned_bounds(
	loop: BaseNode,
	status: CheckStatus,
	condition?: BaseNode,
) {
	// name -> "up" (only increases), "down" (only decreases) or "any"
	const moves = new Map<string, "up" | "down" | "any">();
	/** Names some assignment moves by more than a counter's small step. */
	const leaps = new Set<string>();
	// name -> its assignments: how many, and whether every one is a unit
	// step (`+= 1`) outside any nested loop (one runs per iteration at most).
	const sites = new Map<string, { count: number; unit_step: boolean }>();
	const note = (name: string, dir: "up" | "down" | "any") => {
		const prev = moves.get(name);
		moves.set(name, prev === undefined || prev === dir ? dir : "any");
	};
	/** `name += step` sites: their direction depends on what `step` is. */
	const addends: [string, string][] = [];
	const seen = new Set<object>();
	const walk = (node: unknown, nested: boolean) => {
		if (!node || typeof node !== "object" || seen.has(node)) return;
		seen.add(node);
		if (Array.isArray(node)) {
			for (const child of node) walk(child, nested);
			return;
		}
		const n = node as BaseNode;
		if (typeof n.node_type !== "string") return;
		if (n.node_type === "assign") {
			const assign = n as unknown as {
				left_value: BaseNode;
				right_value: BaseNode;
				operator?: string;
			};
			if (assign.left_value?.node_type === "value") {
				const name = (assign.left_value as ValueNode).value;
				const addend = variable_addend(assign.operator, assign.right_value);
				if (addend) addends.push([name, addend]);
				else note(name, assignment_direction(name, assign.operator, assign.right_value));
				if (!is_small_step(name, assign.operator, assign.right_value)) leaps.add(name);
				const site = sites.get(name) ?? { count: 0, unit_step: true };
				site.count++;
				site.unit_step &&= !nested && is_unit_step(name, assign.operator, assign.right_value);
				sites.set(name, site);
			}
		}
		// A `ref` argument may be set to anything by the callee.
		const call = n as { ref_param_indices?: number[]; params?: BaseNode[] };
		for (const i of call.ref_param_indices ?? []) {
			const arg = call.params?.[i];
			if (arg?.node_type !== "value") continue;
			// (A container's facts are about its fields: those follow what the
			// callee declares — forget_loop_changed_paths, widen_loop_entry.)
			const name = (arg as ValueNode).value;
			if (holds_plain_value(name, status)) {
				note(name, "any");
				leaps.add(name);
			}
		}
		const inner = nested || (n !== loop && (n.node_type === "for" || n.node_type === "while"));
		for (const [key, child] of Object.entries(n)) {
			if (key === "type" || key === "scope" || key === "parent") continue;
			if (child && typeof child === "object") walk(child, inner || n.node_type === "func");
		}
	};
	walk(loop, false);
	const reached = condition ? limits_reached(condition, sites, moves, status) : [];
	// `j += step` only goes up when `step` is non-negative and stays put.
	const fixed = (name: string) => !moves.has(name) && !addends.some(([n]) => n === name);
	const steps = addends.map(([name, addend]) => {
		const decl = status.values.findLast((v) => v.name === addend);
		return [name, !!decl && fixed(addend) && known_nonnegative(decl) ? "up" : "any"] as const;
	});
	for (const [name, dir] of steps) note(name, dir);
	for (const [name, moved] of moves) {
		const decl = status.values.findLast((v) => v.name === name);
		if (!decl || !is_writable_binding(decl)) continue;
		if (leaps.has(name)) decl.is_counter = undefined;
		// Going one way for long enough wraps, except for a counter.
		const dir = decl.is_counter ? moved : "any";
		// A known start value becomes the preserved bound of a one-way mover.
		const start = typeof decl.const_value === "number" ? decl.const_value : undefined;
		// A counter stepped once per iteration (`while j < 3; j += 1`) by
		// exactly 1 while the condition bounds it from above can't pass the
		// bound by more than one step: `j <= max(start, N)` after the loop
		// (with `j < N`; `j <= N` allows N + 1), whichever way it exits.
		const site = sites.get(name);
		const start_point =
			start ??
			(decl.range_lower !== undefined && decl.range_upper === decl.range_lower + 1
				? decl.range_lower
				: undefined);
		const step_bound =
			start_point !== undefined && site?.count === 1 && site.unit_step && condition
				? counter_bound(name, condition, status, moves)
				: undefined;
		if (start !== undefined && dir === "up") {
			decl.range_lower = decl.range_lower === undefined ? start : Math.max(decl.range_lower, start);
		}
		if (start !== undefined && dir === "down") {
			decl.range_upper = decl.range_upper === undefined ? start : Math.min(decl.range_upper, start);
		}
		decl.const_value = undefined;
		decl.upper_bound_expr = undefined;
		decl.lower_bound_expr = undefined;
		decl.path_bounds = undefined;
		if (dir !== "up") {
			decl.range_lower = undefined;
			decl.lower_bound_exprs = undefined;
			decl.lower_bound_inclusive_exprs = undefined;
		}
		if (dir !== "down") {
			decl.range_upper = undefined;
			decl.upper_bound_exprs = undefined;
			decl.upper_bound_inclusive_exprs = undefined;
		}
		// The interval stays usable with its open side unbounded (the prover's
		// numeric interval needs both ends).
		if (dir === "up" && decl.range_lower !== undefined) {
			decl.range_upper =
				step_bound === undefined ? Infinity : Math.max(start_point!, step_bound) + 1;
		}
		if (dir === "down" && decl.range_upper !== undefined) decl.range_lower = -Infinity;
		if (!(dir === "up" && (decl.range_lower ?? 0) > 0)) decl.nonzero_exprs = undefined;
		decl.alias_of = undefined;
		decl.defined_as = undefined;
		forget_type_length(decl);
		if (decl.disjoint_with) decl.disjoint_with = undefined;
		for (const v of status.values) {
			if (v.disjoint_with?.has(name)) {
				v.disjoint_with = new Set([...v.disjoint_with].filter((d) => d !== name));
			}
		}
		invalidate_token_facts(name, status);
	}
	for (const { decl, limit } of reached) {
		decl.upper_bound_inclusive_exprs = push_new(decl.upper_bound_inclusive_exprs, limit);
	}
}

/**
 * `while j < s.length && …; j += 1` from a `j` that is at most `s.length`: one
 * step from below the limit reaches it at most, so `j <= s.length` afterwards
 * too, however the loop ends. (Forgotten again by the caller if the loop
 * changes the limit itself.)
 */
function limits_reached(
	condition: BaseNode,
	sites: Map<string, { count: number; unit_step: boolean }>,
	moves: Map<string, "up" | "down" | "any">,
	status: CheckStatus,
): { decl: StackValue; limit: string }[] {
	if (condition.node_type === "grouped") {
		return limits_reached((condition as GroupedNodeLike).value, sites, moves, status);
	}
	if (condition.node_type !== "op") return [];
	const op = condition as OperationNode;
	if (op.op === "&&") {
		return [op.left_value, op.right_value].flatMap((c) => limits_reached(c, sites, moves, status));
	}
	if (op.op !== "<" && op.op !== ">") return [];
	const [counter, bound] =
		op.op === "<" ? [op.left_value, op.right_value] : [op.right_value, op.left_value];
	if (counter.node_type !== "value") return [];
	const name = (counter as ValueNode).value;
	const site = sites.get(name);
	const decl = status.values.findLast((v) => v.name === name);
	if (!decl?.is_counter || moves.get(name) !== "up") return [];
	if (site?.count !== 1 || !site.unit_step) return [];
	const limit = expr_to_string(bound, status);
	if (!limit || [...moves.keys()].some((moved) => mentions(limit, moved))) return [];
	if (!offset_stays_in_range(bound, status)) return [];
	const within = new OperationNode(op.start, "<=", counter, bound);
	return evaluate_const_condition(within, status) === true || proves_linearly(within, status)
		? [{ decl, limit }]
		: [];
}

/** `name ± k` with a `k` that a counter could keep adding (overflow.ts). */
function is_small_step(name: string, operator: string | undefined, right: BaseNode): boolean {
	if (assignment_direction(name, operator, right) === "any") return false;
	const step = operator ? right : (right as OperationNode).right_value;
	return Number((step as ValueNode).value) <= MAX_STEP;
}

/** `name += 1` / `name = name + 1`. */
function is_unit_step(name: string, operator: string | undefined, right: BaseNode): boolean {
	const one = (n: BaseNode) => n?.node_type === "value" && (n as ValueNode).value === "1";
	if (operator === "+=") return one(right);
	if (operator || right?.node_type !== "op") return false;
	const op = right as OperationNode;
	return (
		op.op === "+" &&
		op.left_value?.node_type === "value" &&
		(op.left_value as ValueNode).value === name &&
		one(op.right_value)
	);
}

/**
 * The largest value `name` can hold while the loop condition still lets the
 * body run, from a `name < N` / `name <= N` conjunct with N a compile-time
 * number: N - 1 / N. Stepping once past it leaves at most N / N + 1.
 */
function counter_bound(
	name: string,
	condition: BaseNode,
	status: CheckStatus,
	assigned: Map<string, unknown>,
): number | undefined {
	if (condition.node_type === "grouped") {
		return counter_bound(name, (condition as GroupedNodeLike).value, status, assigned);
	}
	if (condition.node_type !== "op") return undefined;
	const op = condition as OperationNode;
	if (op.op === "&&") {
		const l = counter_bound(name, op.left_value, status, assigned);
		const r = counter_bound(name, op.right_value, status, assigned);
		return l === undefined ? r : r === undefined ? l : Math.min(l, r);
	}
	const is_name = (n: BaseNode) => n?.node_type === "value" && (n as ValueNode).value === name;
	let rel: string | undefined;
	let bound: BaseNode | undefined;
	if (is_name(op.left_value)) {
		rel = op.op;
		bound = op.right_value;
	} else if (is_name(op.right_value)) {
		rel = op.op === ">" ? "<" : op.op === ">=" ? "<=" : undefined;
		bound = op.left_value;
	}
	if (!bound || (rel !== "<" && rel !== "<=")) return undefined;
	// A bound the loop changes isn't its pre-loop value on later iterations.
	const names = (expr_to_string(bound, status) ?? "").match(/[A-Za-z_]\w*/g) ?? [];
	if (names.some((n) => assigned.has(n))) return undefined;
	const iv = numeric_interval(bound, status);
	if (!iv || !Number.isFinite(iv.upper)) return undefined;
	// The largest N the bound can be (upper is exclusive).
	const n = iv.upper - 1;
	return rel === "<" ? n : n + 1;
}

type GroupedNodeLike = BaseNode & { value: BaseNode };

/** The variable in `name += variable`. */
function variable_addend(operator: string | undefined, right: BaseNode): string | undefined {
	if (operator !== "+=" || right?.node_type !== "value") return undefined;
	const name = String((right as ValueNode).value);
	return /^[A-Za-z_]\w*$/.test(name) ? name : undefined;
}

/** Whether a variable's own facts say it is at least zero. */
export function known_nonnegative(decl: StackValue): boolean {
	return (
		(typeof decl.const_value === "number" && decl.const_value >= 0) ||
		(decl.range_lower !== undefined && decl.range_lower >= 0) ||
		(decl.lower_bound_inclusive_exprs ?? []).some((e) => /^\d+$/.test(e)) ||
		(decl.lower_bound_exprs ?? []).some((e) => /^-?\d+$/.test(e) && Number(e) >= -1)
	);
}

/** How one assignment moves `name`: `x += k` / `x = x + k` (k a non-negative
 *  literal) is "up", the `-` forms "down", anything else "any". */
function assignment_direction(
	name: string,
	operator: string | undefined,
	right: BaseNode,
): "up" | "down" | "any" {
	const literal = (node: BaseNode): number | undefined => {
		if (node?.node_type !== "value") return undefined;
		const v = Number((node as ValueNode).value);
		return Number.isInteger(v) && v >= 0 ? v : undefined;
	};
	if (operator === "+=" || operator === "-=") {
		if (literal(right) === undefined) return "any";
		return operator === "+=" ? "up" : "down";
	}
	if (operator) return "any";
	if (right?.node_type !== "op") return "any";
	const op = right as OperationNode;
	if (op.left_value?.node_type !== "value" || (op.left_value as ValueNode).value !== name) {
		return "any";
	}
	if (literal(op.right_value) === undefined) return "any";
	return op.op === "+" ? "up" : op.op === "-" ? "down" : "any";
}

/**
 * The receiver field path a no-argument method call returns, as its `out`
 * contract declares it: `out int: out == self.count` → "count",
 * `out == self.items.length` → "items.length". Undefined for any other call.
 */
export function returned_field_of(access: AccessNode, status: CheckStatus): string | undefined {
	const call = access.access as unknown as { name: string; params?: BaseNode[] };
	if (call.params?.length) return undefined;
	const target_type = type_from_value_node(access.target, status);
	if (!target_type?.name || target_type.is_array) return undefined;
	const struct =
		structs_named(status.structs, target_type.name).at(0) ??
		structs_named(status.structs, mono_type_name(target_type)).at(0);
	const func = struct?.functions.find(
		(f) =>
			f.name === call.name &&
			!f.is_static &&
			f.params.length === 1 &&
			f.params[0].is_self_param &&
			!!f.return_constraint,
	);
	return func ? declared_returned_field(func) : undefined;
}

/**
 * The field path an `out == self.<path>` contract says `func` returns
 * (`count`, `items.length`); undefined when it declares no such equality.
 * check_return_node holds every `return` in the body to it.
 */
export function declared_returned_field(func: {
	return_constraint?: BaseNode;
}): string | undefined {
	const constraint = func.return_constraint;
	if (constraint?.node_type !== "op") return undefined;
	const op = constraint as OperationNode;
	if (op.op !== "==" || !op.left_value || !op.right_value) return undefined;
	const is_out = (n: BaseNode): boolean =>
		n.node_type === "value" && (n as ValueNode).value === "out";
	const other = is_out(op.left_value)
		? op.right_value
		: is_out(op.right_value)
			? op.left_value
			: undefined;
	const chain = other ? self_field_chain(other) : undefined;
	return chain && chain[0] === "self" && chain.length >= 2 ? chain.slice(1).join(".") : undefined;
}

/** `self.a.b` → ["self", "a", "b"]; undefined for anything but field reads. */
function self_field_chain(node: BaseNode): string[] | undefined {
	if (node.node_type === "value") return [(node as ValueNode).value];
	if (node.node_type !== "access") return undefined;
	const access = node as AccessNode;
	if (access.access.node_type !== "access_field") return undefined;
	const head = self_field_chain(access.target);
	return head ? [...head, (access.access as AccessFieldNode).name] : undefined;
}
