import add_error from "../add_error.ts";
import type { AsyncMode } from "../nodes/AsyncBlockNode.ts";
import AsyncBlockNode from "../nodes/AsyncBlockNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import BranchNode from "../nodes/BranchNode.ts";
import { is_block_node } from "../nodes/check_node_type.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import IfElseNode from "../nodes/IfElseNode.ts";
import LetNode from "../nodes/LetNode.ts";
import PanicNode from "../nodes/PanicNode.ts";
import Type from "../nodes/Type.ts";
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

export default function parse_async_block(
	status: ParseStatus,
	as_expression = false,
): AsyncBlockNode | undefined {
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

		if (as_expression) return block;
		add_to_parent(block, "Async block", status);
	}
	return undefined;
}

/**
 * `async(timeout = N) { ...; let v }` in expression position: the block's
 * value is its `let`. It lowers to a branch value the backends already join,
 * `if true { async(...) { ... } } else { panic(...) }`, whose `let` is the
 * block's. The yielded value is bound first (`var _await_N = v; let
 * _await_N`) so the checker can wait on it once its type is known: a task
 * yields its result (`_await_N.result()`), which fails with Cancelled at the
 * deadline (check_let_node).
 */
export function parse_async_expression(status: ParseStatus): BaseNode {
	const wrapper = parse_async_wrapper(status);
	// A branch value only joins as a declaration's initializer: bind it to a
	// temp declared ahead of the statement being parsed (not yet added to
	// its block), and read the temp where the expression stood.
	const block = status.stack.findLast((n) => is_block_node(n));
	if (!block || !is_block_node(block)) return wrapper;
	const name = `_async_${wrapper.start}`;
	block.statements.push(
		new DeclarationNode(wrapper.start, "private", "const", name, undefined, wrapper),
	);
	return new ValueNode(wrapper.start, name);
}

function parse_async_wrapper(status: ParseStatus): IfElseNode {
	const start = get_index(status);
	const wrapper = new IfElseNode(start, new ValueNode(start, "true", new Type("bool")));
	const if_branch = new BranchNode(start);
	wrapper.if_branch = if_branch;
	status.stack.push(wrapper);
	status.stack.push(if_branch);
	const block = parse_async_block(status, true);
	status.stack.pop();
	status.stack.pop();
	if (!block) return wrapper;
	block.is_expression = true;
	if_branch.statements.push(block);
	// A final `if`/`match`/`switch` yields its branches' value: it is the
	// block's `let`.
	const last = block.statements.at(-1) as
		| (BaseNode & { in_statement_position?: boolean; is_statement?: boolean })
		| undefined;
	if (
		last &&
		(last.node_type === "if" || last.node_type === "match" || last.node_type === "switch")
	) {
		last.in_statement_position = false;
		last.is_statement = false;
		block.statements[block.statements.length - 1] = new LetNode(last.start, last);
	}
	const ends =
		last?.node_type === "let" ||
		block.statements.at(-1)?.node_type === "let" ||
		last?.node_type === "return" ||
		last?.node_type === "panic" ||
		last?.node_type === "todo";
	if (!ends) {
		add_error(
			status,
			`An 'async' block used as a value yields it with 'let' — end it with 'let', 'return' or 'panic'`,
			block.start,
		);
	}
	bind_yields(block.statements);
	const else_branch = new BranchNode(start, [new PanicNode(start, "unreachable")]);
	wrapper.else_branch = else_branch;
	return wrapper;
}

/**
 * Bind each `let` the block yields through (`var _await_N = v; let
 * _await_N`), so the checker can wait on a task or lift a plain value once
 * the type is known. A `let` of a branch value binds inside its arms
 * instead: each arm then yields the expression's `T ! Cancelled` itself.
 */
function bind_yields(statements: BaseNode[]) {
	for (let i = 0; i < statements.length; i++) {
		const stmt = statements[i];
		if (stmt.node_type !== "let") continue;
		const yielded = stmt as LetNode;
		const value = yielded.value as BaseNode & {
			if_branch?: BranchNode;
			else_branch?: BranchNode;
			cases?: { branch: BranchNode }[];
		};
		if (value.node_type === "if" || value.node_type === "match" || value.node_type === "switch") {
			for (const arm of [
				value.if_branch,
				...(value.cases ?? []).map((c) => c.branch),
				value.else_branch,
			]) {
				if (arm) bind_yields(arm.statements);
			}
			continue;
		}
		const name = `_await_${yielded.start}`;
		const bind = new DeclarationNode(yielded.start, "private", "var", name, undefined, value);
		yielded.value = new ValueNode(yielded.start, name);
		yielded.async_yield = true;
		statements.splice(i, 0, bind);
		i++;
	}
}
