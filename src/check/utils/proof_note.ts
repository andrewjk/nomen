import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import { expression_to_source } from "../../nodes/expression_to_source.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { expr_to_string } from "./flow_bounds.ts";
import { find_counterexample } from "./linear_proof.ts";

/** How many facts a message lists. */
const MAX_KNOWN = 6;
/** A limit this big is the type's or the machine's, not one the code sets. */
const MAX_LIMIT = 2 ** 31;

/**
 * Lines for a constraint that isn't proved: which part of it, what is known of
 * the names in that part, and values that would break it. `unproved` holds the
 * parts, in the words of the code being checked.
 *
 *	  Not known: i < xs.length
 *	  Known: i >= 0
 *	  Nothing rules out: i = 0, xs.length = 0
 */
export default function proof_note(
	unproved: (BaseNode | undefined)[],
	whole: BaseNode,
	status: CheckStatus,
): string {
	const parts = unproved.filter((p): p is BaseNode => !!p && !names_in(p, status).some(is_made_up));
	if (!parts.length || parts.length < unproved.length) return "";
	const lines: string[] = [];
	const sources = parts.map(expression_to_source);
	if (!parts.every(has_source)) return "";
	const missing = sources.join(" && ");
	const example = find_counterexample(parts[0], status);
	const values = Array.isArray(example) ? example : [];
	const open = values.filter((v) => !v.is_known);
	if (missing !== expression_to_source(whole)) {
		lines.push(`${values.length && !open.length ? "Not true" : "Not known"}: ${missing}`);
	}
	const known = [...new Set(parts.flatMap((p) => names_in(p, status)))].flatMap((name) =>
		values
			.filter((v) => v.is_known && v.name === name)
			.map((v): Fact => [name, "==", `${v.value}`])
			.concat(known_of(name, status)),
	);
	if (known.length) lines.push(`Known: ${without_repeats(known).join(", ")}`);
	if (example === "none" || (!example && does_arithmetic(parts[0]))) {
		lines.push("The compiler couldn't decide: it may be true, but isn't proved");
	}
	if (open.length) {
		lines.push(`Nothing rules out: ${open.map((v) => `${v.name} = ${v.value}`).join(", ")}`);
	}
	return lines.map((line) => `\n  ${line}`).join("");
}

type Fact = [name: string, op: string, other: string];
const MIRRORED: Record<string, string> = { "<": ">", "<=": ">=", ">": "<", ">=": "<=" };

/** The facts as text: `a <= b` and `b >= a` once, and only the value of a name
 *  that has a single one. */
function without_repeats(facts: Fact[]): string[] {
	const fixed = new Set(facts.filter(([, op]) => op === "==").map(([name]) => name));
	const said = new Set<string>();
	const out: string[] = [];
	for (const [name, op, other] of facts) {
		const text = `${name} ${op} ${other}`;
		if (said.has(text) || (op !== "==" && fixed.has(name))) continue;
		said.add(text).add(`${other} ${MIRRORED[op] ?? op} ${name}`);
		out.push(text);
	}
	return out.slice(0, MAX_KNOWN);
}

/** Whether an expression can be shown whole (a lambda or a block can't). */
function has_source(node: BaseNode): boolean {
	if (!expression_to_source(node)) return false;
	return node.node_type !== "op" || child_nodes(node).every(has_source);
}

function does_arithmetic(node: BaseNode): boolean {
	if (node.node_type === "op" && /^[-+*/%]$/.test((node as OperationNode).op)) return true;
	return child_nodes(node).some(does_arithmetic);
}

/** A name the compiler gave something. */
function is_made_up(name: string): boolean {
	return name.startsWith("_") || name.includes("._");
}

/** The variables and paths an expression reads. */
function names_in(node: BaseNode, status: CheckStatus): string[] {
	if (node.node_type === "value" || node.node_type === "access") {
		const name = expr_to_string(node, status);
		if (name && /^[A-Za-z_]\w*(\.\w+)*$/.test(name)) {
			return /^(true|false|null)$/.test(name) ? [] : [name];
		}
	}
	return child_nodes(node).flatMap((child) => names_in(child, status));
}

/** What the guards, loops and declarations so far say of `name`. */
function known_of(name: string, status: CheckStatus): Fact[] {
	const root = status.values.findLast((v) => v.name === name.split(".")[0]);
	if (!root) return [];
	const is_path = name.includes(".");
	const path = is_path ? root.path_bounds?.get(name) : undefined;
	const facts = is_path
		? path
		: {
				range_lower: root.range_lower,
				range_upper: root.range_upper,
				lower: root.lower_bound_exprs,
				lower_inclusive: root.lower_bound_inclusive_exprs,
				upper: root.upper_bound_exprs,
				upper_inclusive: root.upper_bound_inclusive_exprs,
			};
	if (!is_path && typeof root.const_value === "number")
		return [[name, "==", `${root.const_value}`]];
	const out: Fact[] = [];
	const { range_lower, range_upper } = facts ?? {};
	if (range_lower !== undefined && range_lower + 1 === range_upper) {
		return [[name, "==", `${range_lower}`]];
	}
	if (range_lower !== undefined && range_lower > -MAX_LIMIT) {
		out.push([name, ">=", `${range_lower}`]);
	}
	if (range_upper !== undefined && range_upper < MAX_LIMIT) {
		out.push([name, "<", `${range_upper}`]);
	}
	const say = (op: string, list: string[] | undefined): void => {
		for (const expr of list ?? []) {
			const is_number = /^[+-]?\d+$/.test(expr);
			if (expr === name || /(^|[^\w])_\w/.test(expr)) continue;
			// (The range already says it, or better.)
			if (is_number && (op[0] === ">" ? range_lower : range_upper) !== undefined) continue;
			out.push([name, op, expr]);
		}
	};
	say(">", facts?.lower);
	say(
		">=",
		facts?.lower_inclusive?.filter((e) => !facts.lower?.includes(e)),
	);
	say("<", facts?.upper);
	say(
		"<=",
		facts?.upper_inclusive?.filter((e) => !facts.upper?.includes(e)),
	);
	if (root.nonzero_exprs?.includes(name)) out.push([name, "!=", "0"]);
	return out;
}
