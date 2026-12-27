import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import OperationNode from "../../nodes/OperationNode.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import evaluate_const_condition from "./evaluate_const_condition.ts";
import { expr_to_string } from "./flow_bounds.ts";
import { parse_bound, room_through } from "./overflow.ts";

/** Bounds derived for a compound argument, in the caller's names. */
export interface CompoundBounds {
	/** The argument is >= 0. */
	nonnegative: boolean;
	/** Strict upper bounds: the argument is < each. */
	upper: string[];
	/** Inclusive upper bounds: the argument is <= each. */
	upper_inclusive?: string[];
	/** A numeric range [lower, upper), when the shape fixes one. */
	range_lower?: number;
	range_upper?: number;
}

/**
 * Bounds for index arguments the offset path can't summarize, each proved
 * from simpler facts about its operands (asked of the same prover, in the
 * caller's scope):
 *
 * - `x % n`: `< n` when `n > 0`; `>= 0` when also `x >= 0` (the remainder
 *   takes the dividend's sign).
 * - `x & m` with a literal `m >= 0`: in `[0, m]`.
 * - `e / c` with a literal `c >= 1`: `>= 0` and `<= e` when `e >= 0`; `< e` when
 *   `e > 0` (so `xs.length / 2` indexes `xs`), and below every strict
 *   upper bound of a non-negative `e`.
 * - `lo + (hi - lo) / c`: in `[lo, hi]` when `hi >= lo`, so `>= 0` when
 *   `lo >= 0` and below every strict upper bound of `hi`.
 * - `a + k` with a guard fact `a <= L - c` and `k < c`, for non-negative `L`
 *   and `c` (so `L - c` didn't wrap): `< L`, and `>= 0` when both operands are.
 * - `n - c - i` (or `n - i - c`) with a literal `c >= 1`: `< n` when
 *   `i >= 0`; `>= 0` when `i <= n - c`. The reverse index `xs.length - 1 - i`.
 */
export default function compound_index_bounds(
	node: BaseNode,
	status: CheckStatus,
): CompoundBounds | undefined {
	node = ungroup(node);
	if (node.node_type !== "op") return undefined;
	const op = node as OperationNode;
	switch (op.op) {
		case "%":
			return remainder_bounds(op, status);
		case "&":
			return mask_bounds(op);
		case "/":
			return quotient_bounds(op, status);
		case "+":
			return midpoint_bounds(op, status) ?? sum_bounds(op, status);
		case "-":
			return reverse_bounds(op, status);
	}
	return undefined;
}

function remainder_bounds(op: OperationNode, status: CheckStatus): CompoundBounds | undefined {
	const divisor = ungroup(op.right_value);
	const n = expr_to_string(divisor, status);
	if (!n || !proves(divisor, ">", zero(), status)) return undefined;
	return {
		nonnegative: proves(ungroup(op.left_value), ">=", zero(), status),
		upper: [n],
	};
}

function mask_bounds(op: OperationNode): CompoundBounds | undefined {
	const m = literal(op.right_value) ?? literal(op.left_value);
	if (m === undefined || m < 0) return undefined;
	return { nonnegative: true, upper: [String(m + 1)], range_lower: 0, range_upper: m + 1 };
}

function quotient_bounds(op: OperationNode, status: CheckStatus): CompoundBounds | undefined {
	const c = literal(op.right_value);
	if (c === undefined || c < 1) return undefined;
	const e = ungroup(op.left_value);
	if (!proves(e, ">=", zero(), status)) return undefined;
	const upper = strict_uppers(e, status);
	const e_str = expr_to_string(e, status);
	if (c >= 2 && e_str && proves(e, ">", zero(), status)) upper.push(e_str);
	return { nonnegative: true, upper, upper_inclusive: e_str ? [e_str] : [] };
}

function midpoint_bounds(op: OperationNode, status: CheckStatus): CompoundBounds | undefined {
	// lo + (hi - lo) / c
	const lo = ungroup(op.left_value);
	const right = ungroup(op.right_value);
	if (right.node_type !== "op") return undefined;
	const div = right as OperationNode;
	if (div.op !== "/" || (literal(div.right_value) ?? 0) < 1) return undefined;
	const diff_node = ungroup(div.left_value);
	if (diff_node.node_type !== "op") return undefined;
	const diff = diff_node as OperationNode;
	if (diff.op !== "-") return undefined;
	const lo_str = expr_to_string(lo, status);
	if (!lo_str || expr_to_string(diff.right_value, status) !== lo_str) return undefined;
	const hi = diff.left_value;
	if (!proves(hi, ">=", lo, status)) return undefined;
	// (Below zero, `hi - lo` may be too big for its type, and wrap.)
	if (!proves(lo, ">=", zero(), status)) return undefined;
	return {
		nonnegative: true,
		upper: strict_uppers(hi, status),
	};
}

function sum_bounds(op: OperationNode, status: CheckStatus): CompoundBounds | undefined {
	// a + k, where a guard left `a <= L - c` (or `a < L - c`) and `k < c`
	// (or `k <= c`, for the strict form): then `a + k < L`. Either operand
	// may carry the fact.
	const a = ungroup(op.left_value);
	const b = ungroup(op.right_value);
	if (a.node_type !== "value" || b.node_type !== "value") return undefined;
	const upper: string[] = [];
	for (const [x, k] of [
		[a, b],
		[b, a],
	] as const) {
		const decl = status.values.findLast((v) => v.name === (x as ValueNode).value);
		const forms: [string[] | undefined, "<" | "<="][] = [
			[decl?.upper_bound_inclusive_exprs, "<"],
			[decl?.upper_bound_exprs, "<="],
		];
		for (const [exprs, k_rel] of forms) {
			for (const e of exprs ?? []) {
				const m = e.match(/^(.+) - ([A-Za-z_][\w.]*)$/);
				if (!m || upper.includes(m[1])) continue;
				const [whole, part] = [parse_bound(m[1]), path_node(m[2])];
				if (!whole || !proves(whole, ">=", zero(), status)) continue;
				if (!proves(k, k_rel, part, status)) continue;
				// Above a `k` that is at least zero, `c` is too.
				if (proves(k, ">=", zero(), status) || proves(part, ">=", zero(), status)) {
					upper.push(m[1]);
				}
			}
		}
		// Or `k < w`, where a guard left `w <= L - a`.
		if (!proves(x, ">=", zero(), status)) continue;
		for (const whole of room_through(k, (x as ValueNode).value, status)) {
			if (upper.includes(whole)) continue;
			const limit = parse_bound(whole);
			if (limit && proves(limit, ">=", zero(), status)) upper.push(whole);
		}
	}
	if (!upper.length) return undefined;
	return {
		nonnegative: proves(a, ">=", zero(), status) && proves(b, ">=", zero(), status),
		upper,
	};
}

function reverse_bounds(op: OperationNode, status: CheckStatus): CompoundBounds | undefined {
	// n - c - i  or  n - i - c
	const left = ungroup(op.left_value);
	if (left.node_type !== "op") return undefined;
	const inner = left as OperationNode;
	if (inner.op !== "-") return undefined;
	let n: BaseNode;
	let i: BaseNode;
	let c: number | undefined;
	if ((c = literal(inner.right_value)) !== undefined) {
		n = inner.left_value;
		i = op.right_value;
	} else if ((c = literal(op.right_value)) !== undefined) {
		n = inner.left_value;
		i = inner.right_value;
	} else {
		return undefined;
	}
	if (c < 1 || literal(i) !== undefined) return undefined;
	const n_str = expr_to_string(n, status);
	if (!n_str || !proves(i, ">=", zero(), status)) return undefined;
	// i <= n - c  ⟺  i < n - (c - 1)
	const limit = c === 1 ? n : new OperationNode(0, "-", n, new ValueNode(0, String(c - 1)));
	return { nonnegative: proves(i, "<", limit, status), upper: [n_str] };
}

/** Strict upper bounds already proved for a bare variable. */
function strict_uppers(node: BaseNode, status: CheckStatus): string[] {
	if (node.node_type !== "value") return [];
	const decl = status.values.findLast((v) => v.name === (node as ValueNode).value);
	return decl?.upper_bound_exprs?.slice() ?? [];
}

function proves(
	left: BaseNode,
	cmp: "<" | "<=" | ">" | ">=",
	right: BaseNode,
	status: CheckStatus,
): boolean {
	if (evaluate_const_condition(new OperationNode(0, cmp, left, right), status) === true) {
		return true;
	}
	// Guard facts are stored on the left operand, so `lo <= hi` answers
	// `hi >= lo` only in its own spelling.
	const mirrored = cmp === "<" ? ">" : cmp === "<=" ? ">=" : cmp === ">" ? "<" : "<=";
	return evaluate_const_condition(new OperationNode(0, mirrored, right, left), status) === true;
}

/** Strip parentheses: `(hi - lo)` parses as a `grouped` node. */
function ungroup(node: BaseNode): BaseNode {
	while (node.node_type === "grouped") node = (node as unknown as { value: BaseNode }).value;
	return node;
}

/** `x.length` as the access chain the prover reads (a bare name stays a value). */
function path_node(path: string): BaseNode {
	const parts = path.split(".");
	let node: BaseNode = new ValueNode(0, parts[0]);
	for (const field of parts.slice(1)) {
		node = new AccessNode(0, node, new AccessFieldNode(0, field));
	}
	return node;
}

function zero(): ValueNode {
	return new ValueNode(0, "0");
}

function literal(node: BaseNode): number | undefined {
	node = ungroup(node);
	if (node.node_type !== "value") return undefined;
	const v = (node as ValueNode).value;
	return /^\d+$/.test(v) ? parseInt(v, 10) : undefined;
}
