import add_error from "../add_error.ts";
import type { AsyncMode } from "../nodes/AsyncBlockNode.ts";
import AsyncBlockNode from "../nodes/AsyncBlockNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import parse_expression from "./parse_expression.ts";
import parse_statement from "./parse_statement.ts";
import type ParseStatus from "./ParseStatus.ts";
import accept from "./utils/accept.ts";
import add_to_parent from "./utils/add_to_parent.ts";
import consume from "./utils/consume.ts";
import consume_name from "./utils/consume_name.ts";
import expect from "./utils/expect.ts";
import get_index from "./utils/get_index.ts";
import peek_current from "./utils/peek_current.ts";

/**
 * Parse the `(name = value, ...)` options shared by `async(opts) { }` and
 * `async name = Nursery(opts) { }` — named arguments, as in a call. Mutates
 * `timeout`/`mode` from the closure.
 */
function parse_nursery_opts(
	status: ParseStatus,
	timeout: (v: BaseNode) => void,
	mode: (m: AsyncMode) => void,
) {
	while (peek_current(status) !== ")" && peek_current(status) !== "") {
		const key_start = get_index(status);
		const key = consume(status);
		if (accept(":", status)) {
			add_error(status, `Name a nursery option with '=': '${key} = …'`, key_start);
		} else if (!accept("=", status)) {
			add_error(status, `Nursery options are named: 'timeout = …' or 'mode = race'`, key_start);
			break;
		}
		const value = parse_expression(status);
		if (key === "timeout") {
			if (value) timeout(value);
		} else if (key === "mode") {
			const v = value?.node_type === "value" ? (value as ValueNode).value : undefined;
			if (v === "race" || v === "all") {
				mode(v);
			} else {
				add_error(status, `A nursery's mode is 'all' or 'race'`, value?.start ?? key_start);
			}
		} else {
			add_error(
				status,
				`Unknown nursery option '${key}' (the options are 'timeout' and 'mode')`,
				key_start,
			);
		}
		if (!accept(",", status)) break;
	}
}

export default function parse_async_block(status: ParseStatus) {
	const start = get_index(status);
	accept("async", status);

	let timeout: BaseNode | undefined;
	let mode: AsyncMode | undefined;
	let nursery_name: string | undefined;

	const next = peek_current(status);
	if (next === "(") {
		// Unnamed form: async(timeout = N, mode = race) { ... }
		accept("(", status);
		parse_nursery_opts(
			status,
			(v) => (timeout = v),
			(m) => (mode = m),
		);
		expect(")", status);
	} else if (next !== "{" && next !== "") {
		// Named form: async <name> { ... }  or  async <name> = Nursery(opts) { ... }
		nursery_name = consume_name(status);
		if (accept("=", status)) {
			// Expect `Nursery` then `( opts )`.
			consume(status); // "Nursery"
			expect("(", status);
			parse_nursery_opts(
				status,
				(v) => (timeout = v),
				(m) => (mode = m),
			);
			expect(")", status);
		}
	}

	if (expect("{", status)) {
		const block = new AsyncBlockNode(start, [], timeout);
		block.mode = mode;
		block.nursery_name = nursery_name;
		status.stack.push(block);
		parse_statement(status);
		expect("}", status);
		status.stack.pop();

		add_to_parent(block, "Async block", status);
	}
}
