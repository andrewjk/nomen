import add_error from "../add_error.ts";
import LetNode from "../nodes/LetNode.ts";
import NestedBlockNode from "../nodes/NestedBlockNode.ts";
import PragmaIfNode from "../nodes/PragmaIfNode.ts";
import parse_expression from "./parse_expression.ts";
import parse_statement from "./parse_statement.ts";
import type ParseStatus from "./ParseStatus.ts";
import accept from "./utils/accept.ts";
import consume from "./utils/consume.ts";
import expect from "./utils/expect.ts";
import get_index from "./utils/get_index.ts";
import parse_arm_value from "./utils/parse_arm_value.ts";
import peek_current from "./utils/peek_current.ts";

/**
 * Compile-time conditionals (docs/COMPTIME.md stage 1), spelled with
 * the language's existing keywords:
 *
 *   #if <condition> { ... } else { ... }
 *
 *   #switch {
 *       case <condition> { ... }
 *       case _ { ... }
 *   }
 *
 * `#switch` mirrors the runtime switch grammar exactly — subject-less,
 * `case`-prefixed conditions, `case _` as the last, catch-all arm — and needs no desugaring: a case condition IS a pragma condition,
 * so compound conditions (`case META.arch == "c" || ...`) evaluate through
 * the same tiny grammar (`META.arch`/`META.platform`, string/bool literals,
 * `== != && || !`, parentheses).
 *
 * Parsing reuses the ordinary expression parser so conditions build the
 * same OperationNode/ValueNode shapes a runtime `if` condition would; the
 * CONDITION grammar is enforced later, structurally, by
 * evaluate_pragma_condition when the checker folds the pragma. Both forms
 * produce a PragmaIfNode; folding is shared.
 */
export default function parse_pragma_if(status: ParseStatus): PragmaIfNode {
	const start = get_index(status);
	consume(status); // #
	consume(status); // if
	const pragma = new PragmaIfNode(start);
	status.stack.push(pragma);

	// `#if <condition> { ... }`
	pragma.branches.push({
		condition: parse_expression(status),
		block: parse_pragma_block(status, pragma),
	});

	// `else { ... }` — bare keyword, like a runtime if; optional.
	if (accept("else", status)) {
		pragma.branches.push({ condition: null, block: parse_pragma_block(status, pragma) });
	}

	status.stack.pop();
	return pragma;
}

export function parse_pragma_switch(status: ParseStatus): PragmaIfNode {
	const start = get_index(status);
	consume(status); // #
	consume(status); // switch
	const pragma = new PragmaIfNode(start);
	status.stack.push(pragma);

	expect("{", status);

	let has_catch_all = false;
	while (accept("case", status)) {
		// `case _` is the catch-all arm: a branch with no condition, like the
		// `else` of an `#if`. As in a runtime switch, it is last and unique.
		if (peek_current(status) === "_") {
			const catch_all_start = get_index(status);
			accept("_", status);
			const block = parse_pragma_case_arm(status, pragma);
			if (has_catch_all) {
				add_error(
					status,
					"duplicate_catch_all_arm",
					"Only one 'case _' arm is allowed",
					catch_all_start,
				);
			} else {
				pragma.branches.push({ condition: null, block });
			}
			has_catch_all = true;
			if (peek_current(status) === "case") {
				add_error(status, "catch_all_not_last", "'case _' must be the last arm", get_index(status));
			}
			continue;
		}
		const condition = parse_expression(status);
		pragma.branches.push({ condition, block: parse_pragma_case_arm(status, pragma) });
	}
	reject_switch_else(status, pragma);

	expect("}", status);

	// The removed `#switch { cases } else { ... }` spelling.
	reject_switch_else(status, pragma);

	status.stack.pop();
	return pragma;
}

/**
 * Report an `else` arm of a `#switch`, inside or after its braces. The arm is
 * still parsed as the catch-all, so nothing in it is reported a second time.
 */
function reject_switch_else(status: ParseStatus, pragma: PragmaIfNode): void {
	if (peek_current(status) !== "else") return;
	add_error(
		status,
		"switch_else_arms",
		`'else' is not a #switch arm — the catch-all is 'case _ { ... }', last inside the braces`,
		get_index(status),
	);
	accept("else", status);
	pragma.branches.push({ condition: null, block: parse_pragma_case_arm(status, pragma) });
}

/**
 * Parse one `#if` arm: `{ ... }`. The PRAGMA stays on the stack as the
 * attach parent (so declarations inside the arm are legal wherever the
 * pragma itself is — file scope, function body, nested block) and its
 * `statements` collector gathers the arm's contents; on `}` the collector
 * moves into a plain block holder that the checker's fold splices from.
 */
function parse_pragma_block(status: ParseStatus, pragma: PragmaIfNode): NestedBlockNode {
	const block_start = get_index(status);
	expect("{", status);
	pragma.statements = [];
	parse_statement(status);
	expect("}", status);
	const block = new NestedBlockNode(block_start, pragma.statements);
	pragma.statements = [];
	return block;
}

/**
 * Parse one `#switch` case arm — the same shapes a runtime switch branch
 * takes: `-> expr` (value) or a `{ ... }` block. `=>` is the LAMBDA
 * introducer, never an arm — it gets a named error and recovers as `->`.
 * Block arms go through the pragma's statement collector (see
 * parse_pragma_block); the expression form synthesizes its one statement
 * directly, exactly like parse_switch's parse_case_branch.
 */
function parse_pragma_case_arm(status: ParseStatus, pragma: PragmaIfNode): NestedBlockNode {
	const block_start = get_index(status);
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
	if (fat_arrow !== undefined || accept("->", status)) {
		const value = parse_arm_value(status);

		pragma.statements = [];
		return new NestedBlockNode(block_start, [new LetNode(value.start, value)]);
	}

	expect("{", status);
	pragma.statements = [];
	parse_statement(status);
	expect("}", status);
	const block = new NestedBlockNode(block_start, pragma.statements);
	pragma.statements = [];
	return block;
}
