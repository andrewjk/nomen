import { is_int_type } from "../../built_in_types.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type MatchNode from "../../nodes/MatchNode.ts";
import type { MatchPattern } from "../../nodes/MatchPattern.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { limits_of } from "./declared_facts.ts";

/** The integers from the first to the second, both included. */
type Span = [number, number];

/**
 * A match on an integer whose arms name every value it can have needs no
 * `case _`: a `Month` matched against 1 to 12. The last arm then takes whatever
 * the others left, so the backends see a match that has an `else`.
 */
export default function complete_int_match(
	match_node: MatchNode,
	match_type: Type,
	status: CheckStatus,
): void {
	const { cases, value } = match_node;
	if (match_node.else_branch || cases.length < 2) return;
	if (!is_int_type(match_type.name) || match_type.is_array || match_type.is_nullable) return;

	const covered: Span[] = [];
	for (const { match_value, pattern, guard } of cases) {
		const spans = spans_of(pattern ?? { kind: "value", node: match_value, start: 0 });
		if (!spans) return;
		if (!guard) covered.push(...spans);
	}
	const last = cases[cases.length - 1];
	if (last.guard) return;

	const { lower, upper } = limits_of(value, status);
	if (lower === undefined || upper === undefined) return;
	let next = lower;
	for (const [from, to] of covered.sort((a, b) => a[0] - b[0])) {
		if (from > next) return;
		next = Math.max(next, to + 1);
	}
	if (next <= upper) return;
	cases.pop();
	match_node.else_branch = last.branch;
}

/** The values a pattern matches, or undefined if it isn't made of integers. */
function spans_of(pattern: MatchPattern): Span[] | undefined {
	switch (pattern.kind) {
		case "value": {
			const n = integer(pattern.node);
			return n === undefined ? undefined : [[n, n]];
		}
		case "range": {
			const low = integer(pattern.low);
			const high = integer(pattern.high);
			if (low === undefined || high === undefined) return undefined;
			const last = pattern.inclusive ? high : high - 1;
			return last < low ? [] : [[low, last]];
		}
		case "or": {
			const all = pattern.alts.map(spans_of);
			return all.every((s) => s !== undefined) ? all.flat() : undefined;
		}
	}
	return undefined;
}

function integer(node: BaseNode): number | undefined {
	const text = node.node_type === "value" ? (node as ValueNode).value : "";
	const n = /^[+-]?\d+$/.test(text) ? Number(text) : undefined;
	return Number.isSafeInteger(n) ? n : undefined;
}
