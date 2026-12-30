import type BaseNode from "../../nodes/BaseNode.ts";
import build_node from "../build_node.ts";
import type BuildStatus from "../BuildStatus.ts";
import { begin_code_scratch, end_code_scratch } from "./code_scratch.ts";

/**
 * Build a controlling expression (an if/while/for condition or a switch-case
 * comparison) and emit it without redundant fully-wrapping outer parentheses.
 * The codegen wraps every binary operation in parens (build_default_binary),
 * so emitting the condition verbatim would read `if ((a == b))`, which clang
 * flags as -Wparentheses-equality ("equality comparison with extraneous
 * parentheses").
 *
 * The condition builds into a scratch buffer (see code_scratch.ts) — the
 * historical capture-and-rollback form rebuilt the WHOLE accumulated code
 * string (`prefix + stripped_suffix`) per condition, an O(code) copy that
 * made builds quadratic in memory.
 */
export default function build_condition(
	node: BaseNode,
	status: BuildStatus,
	options?: { is_loop?: boolean },
) {
	const saved = begin_code_scratch(status);
	const old_in_condition = status.in_condition;
	// A condition is never the enclosing join's target: inside a value-flow
	// `if` (`a || f(x - 1)` lowered to one) the join temp is still set, and a
	// nested value `if` in the condition (`(a || b(…)) || c(…)`) would then
	// build as a statement — `if (if (…`.
	const old_return_assign = status.return_assign;
	status.in_condition = true;
	status.return_assign = undefined;
	record_moves_in_place(status, () => build_node(node, status));
	status.return_assign = old_return_assign;
	status.in_condition = old_in_condition;
	// NOTE: `end_code_scratch` must run BEFORE `status.code +=` — a compound
	// `status.code += end_code_scratch(...)` would read the EMPTY scratch on
	// the left before the call restores the outer code, discarding it.
	const cond = strip_outer_parens(end_code_scratch(status, saved));
	status.code += options?.is_loop ? join_loop_bounds(cond) : cond;
}

/**
 * Build a condition, or an operand that may not run, along with the record of
 * what it moves (`if send(mv text) == 0`). Left for the end of the statement,
 * the record would land in the branch, and a path that skips the branch would
 * free `text` again.
 */
export function record_moves_in_place(status: BuildStatus, build: () => void): void {
	const sets_before = status.pending_mv_owns_sets?.length ?? 0;
	const releases_before = status.pending_string_releases?.length ?? 0;
	const start = status.code.length;
	build();
	const after = [
		...(status.pending_mv_owns_sets?.splice(sets_before) ?? []),
		...(status.pending_string_releases?.splice(releases_before) ?? []),
	];
	if (!after.length) return;
	const built = status.code.slice(start);
	status.label_counter = (status.label_counter ?? 0) + 1;
	const name = `_cond_${status.label_counter}`;
	status.code = `${status.code.slice(0, start)}({ __auto_type ${name} = ${built}; ${after.join(" ")} ${name}; })`;
}

/**
 * `a && b` → `a & b` in a loop condition made only of cheap comparisons.
 *
 * A loop over several lists tests its index against each length:
 *
 *     while (((e >= 0L) && (e < end)) && (e < g->targets.length))
 *
 * As separate exits, clang keeps a counter and a branch for each. Evaluated
 * together they are one exit, whose bounds it merges into one
 * (bench/nomen/components.nm: 14% fewer cycles).
 *
 * Every test must be an ordered comparison of locals, fields, integer
 * literals and their sums. Those have no effects and can't fail: nothing is
 * indexed, called or dereferenced through `*`, and with no `==`, `!=` or
 * bare flag among them, none is the null check a later one relies on.
 */
export function join_loop_bounds(cond: string): string {
	if (!cond.includes(" && ")) return cond;
	const operand = String.raw`\(*-?\w+(?:(?:->|\.)\w+)*(?: [+-] \w+(?:(?:->|\.)\w+)*)?\)*`;
	const test = new RegExp(`^${operand} (?:<|<=|>|>=) ${operand}$`);
	return cond.split(" && ").every((c) => test.test(c)) ? cond.replaceAll(" && ", " & ") : cond;
}

/**
 * Strip outer paren layers that wrap the ENTIRE expression (the opening paren
 * matches only the final character). A layer is removed only when the inner
 * text does not start with `{` — a GCC/clang statement-expression
 * `({ ... })` must keep its wrapper to stay a valid expression.
 */
export function strip_outer_parens(expr: string): string {
	let code = expr.trim();
	while (code.length > 1 && code.startsWith("(") && code.endsWith(")")) {
		if (!opening_paren_wraps_whole(code)) break;
		const inner = code.slice(1, -1).trim();
		if (inner.startsWith("{")) break;
		code = inner;
	}
	return code;
}

/**
 * True when the `(` at index 0 is closed by the final character. Parens
 * inside C string and char literals don't count — the condition
 * `(c == '(')` is fully wrapped (counting the literal's paren left the depth
 * unbalanced, so `if ((c == '('))` kept its extraneous parens).
 */
function opening_paren_wraps_whole(code: string): boolean {
	let depth = 0;
	for (let i = 0; i < code.length; i++) {
		const ch = code[i];
		if (ch === '"' || ch === "'") {
			// Skip to the closing quote, stepping over backslash escapes.
			for (i++; i < code.length && code[i] !== ch; i++) {
				if (code[i] === "\\") i++;
			}
			continue;
		}
		if (ch === "(") depth++;
		else if (ch === ")" && --depth === 0) return i === code.length - 1;
	}
	return false;
}
