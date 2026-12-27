import add_error from "../add_error.ts";
import ForLoopNode from "../nodes/ForLoopNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import parse_expression from "./parse_expression.ts";
import parse_statement from "./parse_statement.ts";
import type ParseStatus from "./ParseStatus.ts";
import accept from "./utils/accept.ts";
import add_to_parent from "./utils/add_to_parent.ts";
import consume from "./utils/consume.ts";
import consume_name from "./utils/consume_name.ts";
import expect from "./utils/expect.ts";
import { foreign_c_for } from "./utils/foreign_idioms.ts";
import get_index from "./utils/get_index.ts";
import peek_current from "./utils/peek_current.ts";

export default function parse_for_loop(status: ParseStatus) {
	const for_start = get_index(status);
	accept("for", status);
	// `for (init; cond; step)` from C/JS: reported and skipped.
	if (foreign_c_for(status)) return;
	const start = get_index(status);
	// `for ref x of arr` — mutable element access (copy-out/copy-back for
	// arrays). `for x of arr` is const by default.
	const item_is_ref = accept("ref", status);
	// `for mv x of list` takes the list and owns each element.
	const item_is_moved = !item_is_ref && accept("mv", status);
	const modifier = peek_current(status);
	if (!item_is_ref && (modifier === "var" || modifier === "const")) {
		add_error(
			status,
			"loop_item_modifier",
			modifier === "const"
				? "a loop item is already const — remove 'const'"
				: `a loop item can't be 'var' — write 'for ref x of …' to change the elements, 'for x of …' to read them, or 'for mv x of …' to take them`,
			start,
		);
		accept(modifier, status);
	}
	// A bare `for of arr` means the loop variable is missing: consume the
	// `of` raw so the usual `Expected of` error fires below instead of a
	// misleading reserved-word error.
	// `for [a, b] of pairs` destructures each element.
	const pattern = peek_current(status) === "[" ? parse_pattern(status) : undefined;
	const value =
		pattern !== undefined
			? "_pair"
			: peek_current(status) === "of"
				? consume(status)
				: consume_name(status);
	if (pattern && item_is_ref) {
		add_error(
			status,
			"ref_pattern_not_supported",
			"'ref' can't bind a '[a, b]' pattern: its names are read-only borrows",
			start,
		);
	}
	if (pattern && item_is_moved) {
		add_error(
			status,
			"moved_pattern_not_supported",
			"'mv' can't take a '[a, b]' pattern apart: write 'for mv x of …' and take its parts in the loop",
			start,
		);
	}
	const item = new ValueNode(start, value);
	// TODO: index option?
	// `in` is THE muscle-memory typo (Python/JS/Rust all iterate with it):
	// name it, then recover as `of` so the rest of the header parses clean.
	if (peek_current(status) === "in") {
		add_error(
			status,
			"in_is_not_nomen",
			`'in' is not Nomen — did you mean 'of'?`,
			get_index(status),
		);
		accept("in", status);
	} else {
		expect("of", status);
	}
	const list = parse_expression(status);

	let update;
	if (accept(";", status)) {
		update = parse_expression(status);
	}

	if (expect("{", status)) {
		const for_loop = new ForLoopNode(for_start, item, list, undefined, update);
		for_loop.item_is_ref = item_is_ref && !pattern;
		for_loop.item_is_moved = item_is_moved && !pattern;
		for_loop.pattern = pattern;

		status.stack.push(for_loop);
		parse_statement(status);
		expect("}", status);
		status.stack.pop();

		add_to_parent(for_loop, "For loop", status);
	}
}

function parse_pattern(status: ParseStatus): ValueNode[] {
	const names: ValueNode[] = [];
	expect("[", status);
	while (peek_current(status) !== "]" && status.i < status.tokens.length) {
		names.push(new ValueNode(get_index(status), consume_name(status)));
		if (!accept(",", status)) break;
	}
	expect("]", status);
	return names;
}
