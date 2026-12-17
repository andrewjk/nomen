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
	// A bare `for of arr` means the loop variable is missing: consume the
	// `of` raw so the usual `Expected of` error fires below instead of a
	// misleading reserved-word error.
	const value = peek_current(status) === "of" ? consume(status) : consume_name(status);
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
		for_loop.item_is_ref = item_is_ref;

		status.stack.push(for_loop);
		parse_statement(status);
		expect("}", status);
		status.stack.pop();

		add_to_parent(for_loop, "For loop", status);
	}
}
