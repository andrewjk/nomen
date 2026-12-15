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
export default function build_condition(node: BaseNode, status: BuildStatus) {
	const saved = begin_code_scratch(status);
	const old_in_condition = status.in_condition;
	// A condition is never the enclosing join's target: inside a value-flow
	// `if` (`a || f(x - 1)` lowered to one) the join temp is still set, and a
	// nested value `if` in the condition (`(a || b(…)) || c(…)`) would then
	// build as a statement — `if (if (…`.
	const old_return_assign = status.return_assign;
	status.in_condition = true;
	status.return_assign = undefined;
	build_node(node, status);
	status.return_assign = old_return_assign;
	status.in_condition = old_in_condition;
	// NOTE: `end_code_scratch` must run BEFORE `status.code +=` — a compound
	// `status.code += end_code_scratch(...)` would read the EMPTY scratch on
	// the left before the call restores the outer code, discarding it.
	const cond = strip_outer_parens(end_code_scratch(status, saved));
	status.code += cond;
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
