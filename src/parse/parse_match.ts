import add_error from "../add_error.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import BranchNode from "../nodes/BranchNode.ts";
import LetNode from "../nodes/LetNode.ts";
import MatchNode from "../nodes/MatchNode.ts";
import type { MatchPattern } from "../nodes/MatchPattern.ts";
import type RangeNode from "../nodes/RangeNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import parse_expression from "./parse_expression.ts";
import parse_statement from "./parse_statement.ts";
import type ParseStatus from "./ParseStatus.ts";
import accept from "./utils/accept.ts";
import consume from "./utils/consume.ts";
import consume_name from "./utils/consume_name.ts";
import expect from "./utils/expect.ts";
import get_index from "./utils/get_index.ts";
import peek_current from "./utils/peek_current.ts";

export default function parse_match(status: ParseStatus): MatchNode {
	const match_start = get_index(status);
	accept("match", status);

	const value = parse_expression(status);

	expect("{", status);

	const match_node = new MatchNode(match_start, value);
	status.stack.push(match_node);

	while (accept("case", status)) {
		// `case _` is the catch-all arm — parsed into `else_branch` so the
		// checker and builders see the same node shape they always have. It
		// must be the last arm and appear at most once (both were syntactically
		// guaranteed by the old outside-the-braces spelling). A guarded
		// `case _ && cond` is an ordinary (pattern) arm.
		if (peek_current(status) === "_" && status.tokens[status.i + 1]?.value !== "&&") {
			const catchall_start = get_index(status);
			accept("_", status);
			const branch = parse_match_branch(status);
			if (match_node.else_branch) {
				add_error(
					status,
					"duplicate_catch_all_arm",
					"Only one 'case _' arm is allowed",
					catchall_start,
				);
			} else if (branch) {
				match_node.else_branch = branch;
			}
			if (peek_current(status) === "case") {
				add_error(status, "catch_all_not_last", "'case _' must be the last arm", get_index(status));
			}
			continue;
		}
		const arm = parse_match_arm_pattern(status);
		const branch = parse_match_branch(status);
		if (branch) {
			match_node.cases.push({
				match_value: arm.value,
				branch,
				params: arm.params,
				param_starts: arm.param_starts,
				pattern: arm.pattern,
				guard: arm.guard,
			});
		}
	}
	if (peek_current(status) === "else") {
		add_error(
			status,
			"else_in_match",
			`'else' is not a match arm — the catch-all is 'case _ -> ...'`,
			get_index(status),
		);
	}

	expect("}", status);

	status.stack.pop();

	if (peek_current(status) === "else") {
		// The removed `match x { cases } else { ... }` spelling — the catch-all
		// lives inside the braces as `case _`.
		add_error(
			status,
			"match_else_outside_braces",
			`match arms live inside the braces — the catch-all is 'case _ -> ...'`,
			get_index(status),
		);
		accept("else", status);
		parse_match_branch(status);
	}

	return match_node;
}

/**
 * `try expr catch { case .notfound -> ... }` — the error-side handler
 * (ERRORS.md). Parsed as a MatchNode carrying `from_try`: the arms are the
 * flat error cases, the success side is implicit (the value flows through),
 * and the checker synthesizes the success arm + lowers the flat arms into
 * the same generated matches `match` used to expose. Same arm grammar as
 * `match` (arrow and block branches, payload bindings, origin-qualified
 * cases in composed sets).
 */
export function parse_try(status: ParseStatus): MatchNode {
	const try_start = get_index(status);
	accept("try", status);

	const value = parse_expression(status);

	if (!accept("catch", status)) {
		add_error(
			status,
			"try_needs_catch",
			`'try' needs a 'catch' block after the expression`,
			get_index(status),
		);
	}

	expect("{", status);

	const match_node = new MatchNode(try_start, value);
	match_node.from_try = true;
	status.stack.push(match_node);

	while (accept("case", status)) {
		// `case _` catches every remaining error (as in `match`).
		if (peek_current(status) === "_") {
			const catchall_start = get_index(status);
			accept("_", status);
			const branch = parse_match_branch(status);
			if (match_node.else_branch) {
				add_error(
					status,
					"duplicate_catch_all_arm",
					"Only one 'case _' arm is allowed",
					catchall_start,
				);
			} else if (branch) {
				match_node.else_branch = branch;
			}
			if (peek_current(status) === "case") {
				add_error(status, "catch_all_not_last", "'case _' must be the last arm", get_index(status));
			}
			continue;
		}
		const pattern = parse_match_case_pattern(status);
		const branch = parse_match_branch(status);
		if (branch) {
			match_node.cases.push({
				match_value: pattern.value,
				branch,
				params: pattern.params,
				param_starts: pattern.param_starts,
			});
		}
	}

	expect("}", status);

	status.stack.pop();

	return match_node;
}

// Parse a match case pattern: an enum case reference (`.caseName`, `Enum.caseName`,
// or bare `caseName`) optionally followed by `(binding, binding, ...)` that binds
// the case's associated data to local names inside the branch.
function parse_match_case_pattern(status: ParseStatus): {
	value: BaseNode;
	params: string[];
	param_starts: number[];
} {
	const start = get_index(status);
	let value: BaseNode;

	const first = peek_current(status);
	if (first === ".") {
		accept(".", status);
		const name = consume(status);
		value = new ValueNode(start, `.${name}`);
	} else if (first && /^[A-Z]/.test(first) && status.tokens[status.i + 1]?.value === ".") {
		// `Enum.caseName` — build an access node manually so the trailing
		// `(bindings)` is not consumed as a function call.
		const enum_name = consume(status);
		accept(".", status);
		const case_name = consume(status);
		const target = new ValueNode(start, enum_name);
		const access = new AccessFieldNode(start, case_name);
		value = new AccessNode(start, target, access);
	} else if (first && /^[A-Z]/.test(first) && status.tokens[status.i + 1]?.value === "(") {
		// `Enum(bindings)` — bind the WHOLE enum value (ERRORS_PLAN stage 5:
		// a flat error arm binding its member error, e.g. `case LoadError(err)`
		// in a composed-set match). The checker resolves the type-named head
		// against the matched Result's error side; without the rewrite it is
		// an ordinary unknown-value pattern.
		const enum_name = consume(status);
		value = new ValueNode(start, enum_name);
	} else {
		value = parse_expression(status);
	}

	const params: string[] = [];
	const param_starts: number[] = [];
	if (accept("(", status)) {
		if (peek_current(status) !== ")") {
			param_starts.push(get_index(status));
			params.push(consume_name(status));
			while (accept(",", status)) {
				param_starts.push(get_index(status));
				params.push(consume_name(status));
			}
		}
		expect(")", status);
	}

	return { value, params, param_starts };
}

function parse_match_branch(status: ParseStatus): BranchNode | null {
	// `=>` is the LAMBDA introducer, never a match arm — name the fix and
	// recover as `->` (the one-line arm value) so the arm still yields.
	const fat_arrow = peek_current(status) === "=>" ? get_index(status) : undefined;
	if (fat_arrow !== undefined) {
		add_error(
			status,
			"arrow_introduces_lambda",
			`'=>' introduces a lambda — use '->' for a one-line branch value, or 'return' for a function return`,
			fat_arrow,
		);
		accept("=>", status);
	}
	// Full `let`/`->` symmetry: one-line arms introduce their value with
	// `->`; `let` yields a BLOCK branch — recover by parsing the arm as
	// `->` so nothing downstream cascades.
	const let_start = peek_current(status) === "let" ? get_index(status) : undefined;
	if (let_start !== undefined) {
		add_error(
			status,
			"let_yields_block",
			`'let' yields a block branch — use '->' for a one-line branch value`,
			let_start,
		);
		accept("let", status);
	}
	if (fat_arrow !== undefined || let_start !== undefined || accept("->", status)) {
		const branch_start = get_index(status);
		let value;
		if (accept("(", status)) {
			value = parse_expression(status);
			expect(")", status);
		} else {
			value = parse_expression(status);
		}

		const branch = new BranchNode(branch_start);
		branch.statements.push(new LetNode(value.start, value));
		return branch;
	}

	if (expect("{", status)) {
		const branch = new BranchNode(get_index(status));
		status.stack.push(branch);

		parse_statement(status);
		expect("}", status);

		status.stack.pop();
		return branch;
	}

	return null;
}

/**
 * A `match` arm's pattern: one or more alternatives (`case .a, .b`), each a
 * plain case pattern or a richer one (nested, struct, range), plus an
 * optional guard (`case .rect(w, h) && w == h`). A plain one-level arm
 * keeps the legacy `{ value, params }` shape untouched; anything richer
 * also carries `pattern` (and `guard`), which the checker lowers.
 */
function parse_match_arm_pattern(status: ParseStatus): {
	value: BaseNode;
	params?: string[];
	param_starts?: number[];
	pattern?: MatchPattern;
	guard?: BaseNode;
} {
	const start = get_index(status);
	const alts: TopAlt[] = [parse_top_alt(status)];
	while (accept(",", status)) {
		alts.push(parse_top_alt(status));
	}
	let guard: BaseNode | undefined;
	if (accept("&&", status)) {
		guard = parse_expression(status, false);
	}
	if (alts.length === 1 && !guard && alts[0].legacy) {
		return alts[0].legacy;
	}
	const pattern: MatchPattern =
		alts.length === 1 ? alts[0].pattern : { kind: "or", alts: alts.map((a) => a.pattern), start };
	const first = alts[0].pattern;
	const value = first.kind === "case" ? first.case_node : new ValueNode(start, "_");
	return { value, pattern, guard };
}

interface TopAlt {
	pattern: MatchPattern;
	/** The legacy arm shape, when this alternative is a plain one-level arm. */
	legacy?: { value: BaseNode; params: string[]; param_starts?: number[] };
}

const PATTERN_END = new Set([",", "&&", "->", "{", "=>", "let", ")", "]"]);

function is_literal_token(token: string | undefined): boolean {
	if (!token) return false;
	if (/^[+-]?\d/.test(token)) return true;
	if (token === "true" || token === "false" || token === "null") return true;
	if (token.length > 1 && token.startsWith('"') && token.endsWith('"')) return true;
	if (token.length > 1 && token.startsWith("'") && token.endsWith("'")) return true;
	return false;
}

function parse_top_alt(status: ParseStatus): TopAlt {
	const start = get_index(status);
	const first = peek_current(status);
	const next = status.tokens[status.i + 1]?.value;
	if (first === "_") {
		accept("_", status);
		return { pattern: { kind: "wild", start } };
	}
	if (first === "." || (first && /^[A-Z]/.test(first) && next === ".")) {
		const pattern = parse_case_pattern(status);
		const args = pattern.args;
		const simple = !args || args.every((a) => a.kind === "bind" || a.kind === "wild");
		const legacy = simple
			? {
					value: pattern.case_node,
					params: (args ?? []).map((a) => (a.kind === "bind" ? a.name : "_")),
					param_starts: (args ?? []).map((a) => a.start),
				}
			: undefined;
		return { pattern, legacy };
	}
	if (first && /^[A-Z]/.test(first) && next === "(") {
		// `Enum(bindings)` — bind the WHOLE enum value (the flat error arm of
		// a composed-set match; see parse_match_case_pattern).
		const legacy = parse_match_case_pattern(status);
		return {
			pattern: { kind: "value", node: legacy.value, start },
			legacy,
		};
	}
	if (first === "[") {
		return { pattern: parse_struct_pattern(status) };
	}
	// A literal or a bare name, optionally the low end of a range. Anything
	// else (an arbitrary expression) keeps the legacy expression pattern.
	const saved = status.i;
	const low = parse_literal_or_name(status);
	if (low) {
		const range_op = peek_current(status);
		if (range_op === ".." || range_op === "..=") {
			accept(range_op, status);
			const high = parse_literal_or_name(status);
			if (high && PATTERN_END.has(peek_current(status) ?? "")) {
				return {
					pattern: { kind: "range", low, high, inclusive: range_op === "..=", start },
				};
			}
		} else if (PATTERN_END.has(peek_current(status) ?? "")) {
			return {
				pattern: { kind: "value", node: low, start },
				legacy: { value: low, params: [] },
			};
		}
	}
	status.i = saved;
	const value = parse_expression(status);
	if (value.node_type === "range") {
		const range = value as RangeNode;
		return {
			pattern: {
				kind: "range",
				low: range.left_value,
				high: range.right_value,
				inclusive: false,
				start,
			},
		};
	}
	return { pattern: { kind: "value", node: value, start }, legacy: { value, params: [] } };
}

/** A literal token (`1`, `-2`, `"a"`, `'c'`, `true`) or a bare name. */
function parse_literal_or_name(status: ParseStatus): BaseNode | undefined {
	const start = get_index(status);
	const token = peek_current(status);
	if (token === "-" && /^\d/.test(status.tokens[status.i + 1]?.value ?? "")) {
		consume(status);
		return new ValueNode(start, `-${consume(status)}`);
	}
	if (is_literal_token(token) || (token && /^[A-Za-z_]\w*$/.test(token) && token !== "_")) {
		const after = status.tokens[status.i + 1]?.value;
		// `Name.x` / `name(…)` are not literals — leave them to the caller.
		if (after === "." || after === "(" || after === "::") return undefined;
		return new ValueNode(start, consume(status));
	}
	return undefined;
}

/** `.name[(sub, …)]` or `Enum.name[(sub, …)]`. */
function parse_case_pattern(status: ParseStatus): MatchPattern & { kind: "case" } {
	const start = get_index(status);
	let case_node: BaseNode;
	let name: string;
	if (accept(".", status)) {
		name = consume(status);
		case_node = new ValueNode(start, `.${name}`);
	} else {
		const enum_name = consume(status);
		accept(".", status);
		name = consume(status);
		case_node = new AccessNode(
			start,
			new ValueNode(start, enum_name),
			new AccessFieldNode(start, name),
		);
	}
	let args: MatchPattern[] | undefined;
	if (accept("(", status)) {
		args = [];
		if (peek_current(status) !== ")") {
			args.push(parse_sub_pattern(status));
			while (accept(",", status)) {
				args.push(parse_sub_pattern(status));
			}
		}
		expect(")", status);
	}
	return { kind: "case", case_node, name, args, start };
}

/** `[x, y = 0, z = .some(v)]` — a struct matched by field name. */
function parse_struct_pattern(status: ParseStatus): MatchPattern {
	const start = get_index(status);
	expect("[", status);
	const fields: { name: string; pattern: MatchPattern }[] = [];
	if (peek_current(status) !== "]") {
		do {
			const field_start = get_index(status);
			const name = consume_name(status);
			if (accept("=", status)) {
				fields.push({ name, pattern: parse_sub_pattern(status) });
			} else {
				fields.push({ name, pattern: { kind: "bind", name, start: field_start } });
			}
		} while (accept(",", status));
	}
	expect("]", status);
	return { kind: "struct", fields, start };
}

/** A pattern in a nested position: a bare name BINDS here. */
function parse_sub_pattern(status: ParseStatus): MatchPattern {
	const start = get_index(status);
	const first = peek_current(status);
	const next = status.tokens[status.i + 1]?.value;
	if (first === "_") {
		accept("_", status);
		return { kind: "wild", start };
	}
	if (first === "." || (first && /^[A-Z]/.test(first) && next === ".")) {
		return parse_case_pattern(status);
	}
	if (first === "[") {
		return parse_struct_pattern(status);
	}
	if (first && /^[a-z_]\w*$/.test(first) && !is_literal_token(first)) {
		consume(status);
		return { kind: "bind", name: first, start };
	}
	const low = parse_literal_or_name(status);
	if (!low) {
		add_error(status, "expected_pattern", `Expected a pattern`, start);
		consume(status);
		return { kind: "wild", start };
	}
	const range_op = peek_current(status);
	if (range_op === ".." || range_op === "..=") {
		accept(range_op, status);
		const high = parse_literal_or_name(status);
		if (high) return { kind: "range", low, high, inclusive: range_op === "..=", start };
		add_error(
			status,
			"expected_end_range",
			`Expected the end of the range pattern`,
			get_index(status),
		);
	}
	return { kind: "value", node: low, start };
}
