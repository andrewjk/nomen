import add_error from "../add_error.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import AnonStructNode from "../nodes/AnonStructNode.ts";
import ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import AssignmentNode from "../nodes/AssignmentNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import BranchNode from "../nodes/BranchNode.ts";
import BreakNode from "../nodes/BreakNode.ts";
import CastNode from "../nodes/CastNode.ts";
import { is_returning_node } from "../nodes/check_node_type.ts";
import ContinueNode from "../nodes/ContinueNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import GroupedNode from "../nodes/GroupedNode.ts";
import IndexNode from "../nodes/IndexNode.ts";
import { is_operation_node } from "../nodes/is_node_type.ts";
import NullAccessNode from "../nodes/NullAccessNode.ts";
import OperationNode, { type Operator } from "../nodes/OperationNode.ts";
import RangeNode from "../nodes/RangeNode.ts";
import type ReturningNode from "../nodes/ReturningNode.ts";
import ReturnNode from "../nodes/ReturnNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import parse_access from "./parse_access.ts";
import parse_array_value from "./parse_array_value.ts";
import { parse_async_expression } from "./parse_async_block.ts";
import { parse_anonymous_function } from "./parse_declaration.ts";
import parse_function_call_parameter from "./parse_function_call_parameter.ts";
import parse_if_else from "./parse_if_else.ts";
import parse_match, { parse_try } from "./parse_match.ts";
import parse_panic_or_todo from "./parse_panic_or_todo.ts";
import parse_string_interpolation from "./parse_string_interpolation.ts";
import parse_switch from "./parse_switch.ts";
import parse_type from "./parse_type.ts";
import type ParseStatus from "./ParseStatus.ts";
import accept from "./utils/accept.ts";
import closes_string from "./utils/closes_string.ts";
import consume from "./utils/consume.ts";
import consume_comptime_name, { comptime_splice_ahead } from "./utils/consume_comptime_name.ts";
import consume_name from "./utils/consume_name.ts";
import continue_access from "./utils/continue_access.ts";
import expect from "./utils/expect.ts";
import expect_close_angle from "./utils/expect_close_angle.ts";
import { foreign_ternary } from "./utils/foreign_idioms.ts";
import get_index from "./utils/get_index.ts";
import parse_embed_file from "./utils/parse_embed_file.ts";
import { parse_type_argument } from "./utils/parse_func_type.ts";
import parse_qualified_name from "./utils/parse_qualified_name.ts";
import mark_moved from "./utils/mark_moved.ts";
import peek_current from "./utils/peek_current.ts";

function restructure_op(
	start: number,
	current_op: Operator,
	current_prec: number,
	current_node: BaseNode,
	expression: OperationNode,
): OperationNode {
	const expression_precedence = operator_precedence(expression.op);
	// `??` groups to the right: `a ?? b ?? c` is `a ?? (b ?? c)`, so each
	// nullable is tried in turn (grouped left, `a ?? b` would be non-nullable
	// and the outer `??` would have no null to replace).
	const right_assoc = current_op === "??" && expression.op === "??";
	if (current_prec <= expression_precedence && !right_assoc) {
		if (is_operation_node(expression.left_value)) {
			const left_op = (expression.left_value as OperationNode).op;
			const left_prec = operator_precedence(left_op);
			if (current_prec <= left_prec && !(current_op === "??" && left_op === "??")) {
				const restructured_left = restructure_op(
					start,
					current_op,
					current_prec,
					current_node,
					expression.left_value as OperationNode,
				);
				return new OperationNode(start, expression.op, restructured_left, expression.right_value);
			}
		}
		return new OperationNode(
			start,
			expression.op,
			new OperationNode(start, current_op, current_node, expression.left_value),
			expression.right_value,
		);
	}
	return new OperationNode(start, current_op, current_node, expression);
}

// Attempt to parse a generic argument list `Name<...>` at the current position,
// where `node` is the `Name` value that preceded the `<`.
//
// The tokenizer greedily lexes `>>` (and `>>>`) as the shift operator, so nested
// generic closes like `Map<int, Wrap<int>>` arrive as a single `>>` token; the
// type-arg parser peels one angle off at a time (see expect_close_angle) so the
// closing is handled correctly.
//
// Returns the parsed type arguments when the `<` really opens a generic list
// that is properly closed and immediately followed by
//   `(` — a typed constructor or call, e.g. `Array<int>(...)`;
//   `.` — method access on a generic type, e.g. `Vec<int>.new`;
//   `)` or `,` — a bare generic instantiation used as a VALUE, e.g. the
//       `List<int>` spelling of a comptime `type` argument
//       (`zero(List<int>)`) — gated on a PascalCase base name so ordinary
//       lowercase comparisons (`foo(a < b, c > d)`, `foo(a < b)`) keep
//       parsing as comparisons.
// Otherwise returns null after fully restoring parser state —
// including any in-place `>>`-peeling mutations performed on tokens, and any
// errors appended while probing — so the caller can treat the `<` as a
// comparison/shift operator instead. This avoids the old greedy scan, which
// matched a comparison `<` against a distant shift `>>` and produced false
// "Expected >" errors (see e.g. `while i < other_len || ...`).
//
// A cheap lookahead gate skips the attempt entirely when the token after `<`
// cannot open a type argument (COMPILER_PERF tranche 1): every type starts
// word-shaped (a name, or the view/ref/ptr markers), with `[` (a tuple /
// anonymous enum) or with a comptime `#self` / `#{...}` — parse_type's complete starter set — so a literal, `(`, or
// operator follower can only be a comparison operand. Refusing there costs
// nothing: no snapshot, no journal entry, no error to trim.
const WORD_TOKEN_RE = /^[A-Za-z_]\w*$/;

export function try_parse_generic_args(
	status: ParseStatus,
	base_name?: string,
	require_call = false,
): Type[] | null {
	const saved_i = status.i;
	// Journal token-value peels instead of snapshotting every token's value:
	// the only in-place mutation a type-arg attempt performs is
	// expect_close_angle's `>>` peeling (see the journal contract on
	// ParseStatus). The old full-stream `tokens.map(t => t.value)` allocated
	// an entry per token per attempt — every `a < b` comparison in the
	// program paid a whole-token-stream copy on its failed probe. Journals
	// chain: a nested speculative parse restores the outer journal on exit.
	const journal: { idx: number; value: string }[] = [];
	const saved_journal = status.value_journal;
	status.value_journal = journal;
	const saved_errors = status.errors.length;
	const restore = (): null => {
		status.i = saved_i;
		for (let k = journal.length - 1; k >= 0; k--) {
			status.tokens[journal[k].idx].value = journal[k].value;
		}
		status.errors.length = saved_errors;
		status.value_journal = saved_journal;
		return null;
	};
	accept("<", status);
	const open = peek_current(status);
	const comptime_type =
		open === "#" && ["{", "self"].includes(status.tokens[status.i + 1]?.value ?? "");
	if (open === undefined || (open !== "[" && !comptime_type && !WORD_TOKEN_RE.test(open))) {
		return restore();
	}
	const type_args: Type[] = [];
	try {
		type_args.push(parse_type_argument(status));
		while (peek_current(status) === ",") {
			accept(",", status);
			type_args.push(parse_type_argument(status));
		}
		if (!expect_close_angle(status)) throw new Error("no close angle");
	} catch {
		return restore();
	}
	const follow = peek_current(status);
	if (require_call && follow !== "(") return restore();
	if (follow === "(" || follow === ".") {
		status.value_journal = saved_journal;
		return type_args;
	}
	// A bare generic instantiation as a VALUE — the `List<int>` spelling of a
	// comptime `type` argument (`zero(List<int>)`, `f(List<int>, x)`). Only a
	// PascalCase base qualifies: type names are capitalized, so every
	// lowercase operand keeps its comparison reading (`foo(a < b)`,
	// `foo(a < b, c > d)`), and a generic spelling still has to close right
	// at the argument boundary (`)` or `,`) to win the probe.
	if ((follow === ")" || follow === ",") && base_name && /^[A-Z]/.test(base_name)) {
		status.value_journal = saved_journal;
		return type_args;
	}
	return restore();
}

// Does the `(` at the current position start an anonymous function body —
// `(params) => expr` — rather than a parenthesized expression? Only `=>`
// after the matching `)` qualifies: a block body requires the `func`
// keyword, since a parenthesized group followed by a block is elsewhere
// exactly a statement condition (`if (cond) { ... }`). Returns the starter
// token, or undefined for a grouped expression.
export function anonymous_function_body_start(status: ParseStatus): string | undefined {
	let depth = 0;
	for (let i = status.i; i < status.tokens.length; i++) {
		const v = status.tokens[i].value;
		if (v === "(") depth++;
		else if (v === ")") {
			depth--;
			if (depth === 0) {
				const next = status.tokens[i + 1]?.value;
				if (next === "=>") return next;
				return undefined;
			}
		}
	}
	return undefined;
}

/**
 * A `#{...}` splice naming a type in an expression — `#{t.name}Columns()`,
 * `Box_#{t.name}<int>()`, `#{t.name}.parse(s)`. The template is the value until
 * the `#for` expands. A loop binding used as a value has its own spelling.
 */
function parse_spliced_type_name(status: ParseStatus, start: number): ValueNode {
	const template = consume_comptime_name(status) ?? "";
	if (template && !["(", "<", "."].includes(peek_current(status) ?? "")) {
		add_error(
			status,
			"invalid_name_splice",
			`'${template}' names a type here, so it needs a call or a member after it — a binding's value is '#i' or 'field.name'`,
			start,
		);
	}
	return new ValueNode(start, template);
}

function parse_anon_struct(start: number, status: ParseStatus, base?: BaseNode): AnonStructNode {
	const fields: { name: string; value: BaseNode }[] = [];
	while (peek_current(status) !== "]") {
		const name = consume_name(status);
		expect("=", status);
		const value = parse_expression(status);
		fields.push({ name, value });
		if (!accept(",", status)) break;
	}
	expect("]", status);
	const node = new AnonStructNode(start, fields);
	node.base = base;
	return node;
}

/**
 * A `(` right after a call (`f(a)(b)`). On a new line it starts the next
 * statement: returns true and the caller ends its expression there. On the
 * same line it is a call of the call's result, which isn't supported (and
 * used to drop the first call silently): reports that and returns false.
 */
export function paren_after_call(node: BaseNode, status: ParseStatus): boolean {
	const is_call =
		node.node_type === "func_call" ||
		(node.node_type === "access" && (node as AccessNode).access.node_type === "access_func");
	if (!is_call) return false;
	const previous = status.tokens[status.i - 1];
	const paren = status.tokens[status.i];
	if (previous && paren && status.source?.slice(previous.i, paren.i).includes("\n")) {
		return true;
	}
	add_error(
		status,
		"cannot_call_result",
		"Cannot call the result of a call directly; bind it to a name first",
		get_index(status),
	);
	return false;
}

/** A `?.` hop on `node` (the `?.` is the current token): a field, or a
 *  method call when `(` follows the member name. */
function parse_null_access(status: ParseStatus, node: BaseNode): NullAccessNode {
	accept("?.", status);
	const field_start = get_index(status);
	const field_name = consume(status);
	let access: AccessFieldNode | AccessFunctionCallNode;
	if (peek_current(status) === "(") {
		accept("(", status);
		const func = new AccessFunctionCallNode(field_start, field_name);
		if (peek_current(status) !== ")") {
			parse_function_call_parameter(func, status);
		}
		expect(")", status);
		access = func;
	} else {
		access = new AccessFieldNode(field_start, field_name);
	}
	return new NullAccessNode(node.start, node, access);
}

function parse_postfix_chain(status: ParseStatus, node: BaseNode, leading_value: string): BaseNode {
	// Apply postfix operations (`.access` and `(call)`) to a primary node.
	// Used for the operand of prefix unary operators (`!`, unary `-`) so that
	// `!f(x)`, `!a.b.c`, `-obj.method(x).field` parse the full postfix chain as
	// the operand before the unary operator applies. Mirrors the postfix cases
	// of parse_expression's main loop.
	while (true) {
		const current = peek_current(status);
		if (current === ".") {
			accept(".", status);
			node = continue_access(node, parse_access(leading_value, status));
		} else if (current === "?.") {
			// `-a?.b`, `!a?.ok`: the whole chain is the operand.
			node = parse_null_access(status, node);
		} else if (current === "(") {
			accept("(", status);
			const call_name = node.node_type === "value" ? (node as ValueNode).value : leading_value;
			const func = new FunctionCallNode(node.start, call_name);
			if (node.node_type === "value") func.qualifier = (node as ValueNode).qualifier;
			if (peek_current(status) !== ")") {
				parse_function_call_parameter(func, status);
			}
			expect(")", status);
			node = func;
		} else {
			return node;
		}
	}
}

function parse_primary(status: ParseStatus, value: string): BaseNode {
	const start = get_index(status);
	switch (value) {
		case "!": {
			consume(status);
			const next = peek_current(status) || "??";
			let inner: BaseNode = parse_primary(status, next);
			inner = parse_postfix_chain(status, inner, next);
			return new OperationNode(start, "!", inner, inner);
		}
		case "-": {
			// Unary minus on a non-literal (e.g. `-d`, `-(a + b)`, `-obj.field`).
			// Integer literals already fold their sign into one token, so this
			// fires for variables, accesses, and call results. Lowers to a
			// dedicated `u-` operator (handled like `!`) rather than `0 - x` so
			// it isn't reassociated by the binary `-` precedence logic.
			consume(status);
			const next = peek_current(status) || "??";
			let inner: BaseNode = parse_primary(status, next);
			inner = parse_postfix_chain(status, inner, next);
			return new OperationNode(start, "u-", inner, inner);
		}
		case ".": {
			consume(status);
			const name = consume(status);
			return new ValueNode(start, `.${name}`);
		}
		case "[": {
			const next = status.tokens[status.i + 1]?.value;
			const after_next = status.tokens[status.i + 2]?.value;
			if (next && after_next === "=") {
				consume(status);
				return parse_anon_struct(start, status);
			}
			// `[ .. <base>, field = value, ... ]`: a struct literal seeded from
			// a base expression. The base is parsed as a full expression (it
			// runs until the `,` or `]`), then named fields follow. The base
			// may also stand alone (`[ .. x ]` is a copy of `x`).
			if (next === "..") {
				consume(status);
				consume(status);
				const base = parse_expression(status);
				accept(",", status);
				return parse_anon_struct(start, status, base);
			}
			consume(status);
			const node = new ArrayValuesNode(start);
			if (peek_current(status) !== "]") {
				parse_array_value(node as ArrayValuesNode, status);
			}
			expect("]", status);
			return node;
		}
		case "(": {
			// A `(params) => expr` group is an anonymous function value;
			// otherwise it is a parenthesized expression.
			if (anonymous_function_body_start(status)) {
				const func = parse_anonymous_function("", status);
				if (func) return func;
			}
			consume(status);
			const node = new GroupedNode(start, parse_expression(status));
			expect(")", status);
			return node;
		}
		case "#": {
			// Compile-time `#` entries in expression position. `#<binding>` —
			// a comptime binding value from an enclosing `#for` (a range
			// index, a table string), rewritten to its literal at expansion;
			// `#self` — the conformer's own name/type, bound inside trait
			// default bodies and `#{field.name}`-generated members
			// (utils/trait_defaults.ts). Both resolve through the comptime
			// rewrites before the body is checked, so an unbound use is a
			// loud check error. Anything else falls through to
			// `#embed_file("path")` — a compile-time string literal of the
			// file's contents (see parse_embed_file) — which consumes the
			// `#` itself and validates the directive name.
			if (comptime_splice_ahead(status)) return parse_spliced_type_name(status, start);
			const word = status.tokens[status.i + 1]?.value;
			if (word !== "embed_file") {
				consume(status); // #
				consume(status); // the binding/entry word
				return new ValueNode(start, `#${word}`);
			}
			return parse_embed_file(status);
		}
		case "if": {
			return parse_if_else(status);
		}
		case "async": {
			return parse_async_expression(status);
		}
		case "match": {
			return parse_match(status);
		}
		case "try": {
			return parse_try(status);
		}
		case "switch": {
			return parse_switch(status);
		}
		case "{": {
			// A missing condition (`if {`): the body's own brace, which the
			// statement parser reports ("Expected {").
			const before = status.tokens[status.i - 1]?.value;
			if (before === "if" || before === "while" || before === "match" || before === "switch") {
				const v = consume(status);
				return new ValueNode(start, v);
			}
			// A brace can't start a value (there are no object literals).
			// Skip the braced group so the rest of the file still parses as
			// written, and stand a literal in for it.
			add_error(
				status,
				"unexpected_brace",
				`Unexpected '{' — a value was expected here; construct a struct with its name, e.g. Point(1, 2)`,
				start,
			);
			let depth = 0;
			while (status.i < status.tokens.length) {
				const token = consume(status);
				if (token === "{") depth += 1;
				if (token === "}" && --depth === 0) break;
			}
			return new ValueNode(start, "0");
		}
		default: {
			// The keyword form of an anonymous function value —
			// `func (out int) { ... }` / `func (x) => x * 2` — alongside the
			// bare `(params) ...` forms. The named-function statement is
			// parsed at statement level and never reaches parse_expression,
			// so `func` followed by a parameter list here is unambiguously
			// the anonymous form; anything else falls through and errors
			// naturally.
			if (value === "func" && status.tokens[status.i + 1]?.value === "(") {
				consume(status);
				const func = parse_anonymous_function("", status);
				if (func) return func;
			}
			if (comptime_splice_ahead(status)) return parse_spliced_type_name(status, start);
			if (value && value.startsWith('"') && !closes_string(value, 1)) {
				return parse_string_interpolation(status);
			} else {
				const v = consume(status);
				// `Controls::Button` — qualified references flatten to the bare name
				const { base, qualifier } = parse_qualified_name(status, v, start);
				const node = new ValueNode(start, base);
				if (qualifier) node.qualifier = qualifier;
				return node;
			}
		}
	}
}

/**
 * An expression returns a value and can be used e.g. on the right side of an assignment, as the
 * initial value of a declaration or as a parameter value in a function call
 */
export default function parse_expression(status: ParseStatus, allow_assignment = true): BaseNode {
	const start = get_index(status);
	// A leading `mv` marks the whole expression as an ownership transfer
	// (e.g. `b = mv a`, `var X b = mv a`) rather than a copy. `mv` is also a
	// declaration keyword, but only at statement start (handled by parse_statement);
	// here, inside an expression, it is unambiguously the mv prefix. Function
	// call parameters consume their own `mv` (parse_function_call_parameter)
	// before calling parse_expression, so this never double-processes them.
	const is_move = accept("mv", status);
	let value = peek_current(status) || "??";
	let node = parse_primary(status, value);

	// Get any accesses or operations applied to the value
	while (true) {
		const current_value = peek_current(status);
		switch (current_value) {
			case ".": {
				accept(".", status);
				node = continue_access(node, parse_access(value, status));
				break;
			}
			case "?.": {
				// ERRORS_PLAN nullable chaining: `a?.b` — the member access
				// short-circuits on a null target. An ordinary `.` after it
				// continues the value path; another `?.` adds a hop. A
				// METHOD call hop (`a?.m(args)`) parses the same way — the
				// `?.` member is an AccessFunctionCallNode when `(` follows.
				node = parse_null_access(status, node);
				break;
			}
			case "[": {
				// Postfix indexing `p[i]` — the raw-pointer element access of
				// `unsafe` code (the checker rejects it on non-pointer
				// targets and outside unsafe contexts). Array-literal `[`
				// only ever appears in primary position, so this is
				// unambiguous.
				accept("[", status);
				const index = parse_expression(status, false);
				expect("]", status);
				node = new IndexNode(node.start, node, index);
				break;
			}
			case "!": {
				// ERRORS_PLAN: postfix `!` — propagate. `fetch(u)!` evaluates
				// the Result once; the fail case RETURNS from the enclosing
				// function with the error, the ok case yields the success
				// value into the enclosing expression. (A lone `!` token —
				// `!=` and `!!` lex as compounds, so this case only fires on
				// the true postfix form.)
				accept("!", status);
				node = new OperationNode(node.start, "p!", node, node);
				break;
			}
			case "(": {
				// `f(a)(b)`: calling a call's result isn't supported, and
				// used to drop the first call silently.
				if (paren_after_call(node, status)) {
					if (is_move) mark_moved(node);
					return node;
				}
				accept("(", status);
				// Convert `Array(...)` calls into ArrayValuesNode (array literal)
				if (node.node_type === "value" && (node as ValueNode).value === "Array") {
					const arr = new ArrayValuesNode(start);
					if (peek_current(status) !== ")") {
						parse_array_value(arr, status);
					}
					expect(")", status);
					node = arr;
					break;
				}
				// Use the parsed ValueNode's value as the call name when the
				// initial peek was a leading `.` (e.g. `.fixed(50)`), so the
				// FunctionCallNode carries `.fixed` rather than the bare `.`.
				const call_name = node.node_type === "value" ? (node as ValueNode).value : value;
				const func = new FunctionCallNode(start, call_name);
				if (node.node_type === "value") func.qualifier = (node as ValueNode).qualifier;
				if (peek_current(status) !== ")") {
					parse_function_call_parameter(func, status);
				}
				expect(")", status);
				node = func;
				break;
			}
			case "+":
			case "-":
			case "*":
			case "/":
			case "%":
			case "==":
			case "!=":
			case ">":
			case ">=": {
				consume(status);
				const expression = parse_expression(status, allow_assignment);
				if (is_operation_node(expression)) {
					node = restructure_op(
						start,
						current_value,
						operator_precedence(current_value),
						node,
						expression,
					);
				} else {
					node = new OperationNode(start, current_value, node, expression);
				}
				break;
			}
			case "<": {
				if (node.node_type === "value") {
					const type_args = try_parse_generic_args(status, (node as ValueNode).value);
					if (type_args !== null) {
						const name = (node as ValueNode).value;
						// Attach type_args to the value node so subsequent .method() access
						// can route to the correctly monomorphized struct
						(node as ValueNode).type_args = type_args;
						// If followed by `(`, it's a typed constructor call like Array<int>(...)
						if (peek_current(status) === "(") {
							accept("(", status);
							// Convert Array<T>(...) into ArrayValuesNode (array literal)
							if (name === "Array") {
								const arr = new ArrayValuesNode(start);
								// `Array<int?>(1, null)`: a nullable element can't be
								// inferred from the values, so the literal carries it.
								const elem = type_args?.length === 1 ? type_args[0] : undefined;
								if (elem?.is_nullable && !elem.is_array) {
									arr.type = new Type(elem.name);
									arr.type.type_args = elem.type_args;
									arr.type.is_nullable = true;
									arr.type.is_array = true;
									arr.type.is_array_heap = true;
								}
								if (peek_current(status) !== ")") {
									parse_array_value(arr, status);
								}
								expect(")", status);
								node = arr;
							} else {
								const func = new FunctionCallNode(start, name);
								func.type_args = type_args;
								if (peek_current(status) !== ")") {
									parse_function_call_parameter(func, status);
								}
								expect(")", status);
								node = func;
							}
						}
						break;
					}
				}

				consume(status);
				const lt_expr = parse_expression(status, allow_assignment);
				if (is_operation_node(lt_expr)) {
					node = restructure_op(start, "<", operator_precedence("<"), node, lt_expr);
				} else {
					node = new OperationNode(start, "<", node, lt_expr);
				}
				break;
			}
			case "<=":
			case "&&":
			case "||":
			case "<<":
			case ">>":
			case "&":
			case "|":
			case "^":
			case "??":
			case "!!": {
				consume(status);

				// Early exit in place of the fallback: `x ?? return`, `r !!
				// return -1`, `x ?? break`, `x ?? continue`, `x ?? panic("…")`
				// (or `todo`). Lowered to a guard after parsing
				// (parse/utils/lower_early_exits.ts).
				const exit_word = peek_current(status);
				if (
					exit_word === "return" ||
					exit_word === "break" ||
					exit_word === "continue" ||
					exit_word === "panic" ||
					exit_word === "todo"
				) {
					node = new OperationNode(start, current_value, node, parse_early_exit(status));
					break;
				}

				// TODO: Proper order of operations
				// Like https://en.cppreference.com/w/c/language/operator_precedence
				const expression = parse_expression(status, allow_assignment);
				if (is_operation_node(expression)) {
					const current_precedence = operator_precedence(current_value);
					node = restructure_op(start, current_value, current_precedence, node, expression);
				} else {
					node = new OperationNode(start, current_value, node, expression);
				}
				break;
			}
			case "?": {
				// A lone `?` after a value is the C conditional (`T?` is
				// only ever parsed as a type): report it and step over both
				// arms, keeping the condition as the expression.
				foreign_ternary(status, () => parse_expression(status, false));
				break;
			}
			case "as": {
				consume(status);
				const target_type = parse_type(status);
				node = new CastNode(start, node, target_type);
				break;
			}
			case "..": {
				consume(status);
				const range = new RangeNode(start, node, parse_expression(status));
				node = range;
				break;
			}
			case "=":
			case "+=":
			case "-=":
			case "*=":
			case "/=":
			case "%=": {
				if (!allow_assignment) {
					if (is_move) mark_moved(node);
					return node;
				}
				const op = consume(status);
				const rhs = parse_expression(status);
				const assign = new AssignmentNode(start, node, rhs, op === "=" ? undefined : op);
				if (peek_current(status) === "swap") {
					consume(status);
					assign.swap = parse_expression(status);
				}
				node = assign;
				break;
			}
			default: {
				if (is_move) mark_moved(node);
				return node;
			}
		}
	}
}

function operator_precedence(op: string) {
	// Tightest binds first (smaller number). Bitwise `&`/`^`/`|` sit BETWEEN
	// the shifts and the comparisons — tighter than `==`, unlike C — so
	// `flags & X == X` parses as `(flags & X) == X` (the Go/Rust order; the
	// C placement is the classic precedence trap the language fixes).
	switch (op) {
		case "!":
		case "u-": {
			return 2;
		}
		case "*":
		case "/":
		case "%": {
			return 3;
		}
		case "+":
		case "-": {
			return 4;
		}
		case "<<":
		case ">>": {
			return 5;
		}
		case "&": {
			return 6;
		}
		case "^": {
			return 7;
		}
		case "|": {
			return 8;
		}
		case ">":
		case ">=":
		case "<":
		case "<=": {
			return 9;
		}
		case "==":
		case "!=": {
			return 10;
		}
		case "&&": {
			return 11;
		}
		case "||": {
			return 12;
		}
		case "??":
		case "!!": {
			return 13;
		}
		case "=":
		case "+=":
		case "-=":
		case "*=":
		case "/=":
		case "%=":
		case "<<=":
		case ">>=":
		case "&=":
		case "^=":
		case "|=": {
			return 14;
		}
		default: {
			return 100;
		}
	}
}

/**
 * The exit arm of `x ?? return [value]` / `x ?? break` / `x ?? continue` /
 * `x ?? panic("…")` / `x ?? todo("…")`: a branch holding the one exit
 * statement. A `return` value is read only from the same line (a bare
 * `return` ends the binding).
 */
function parse_early_exit(status: ParseStatus): BranchNode {
	status.saw_early_exit = true;
	const branch = new BranchNode(get_index(status));
	branch.is_early_exit = true;
	const word = peek_current(status);
	const start = get_index(status);
	if (word === "return") {
		const return_token = status.tokens[status.i];
		accept("return", status);
		const next = status.tokens[status.i];
		const same_line =
			!!next &&
			(status.source === undefined || !status.source.slice(return_token.i, next.i).includes("\n"));
		let value: BaseNode | null = null;
		if (same_line && next.value !== "}" && next.value !== ";" && next.value !== ")") {
			value = parse_expression(status);
		}
		branch.statements.push(new ReturnNode(start, value));
		for (let i = status.stack.length - 1; i >= 0; i--) {
			if (is_returning_node(status.stack[i])) {
				(status.stack[i] as ReturningNode).has_return = true;
				if (status.stack[i].node_type === "func") break;
			}
		}
	} else if (word === "break") {
		accept("break", status);
		branch.statements.push(new BreakNode(start));
	} else if (word === "panic" || word === "todo") {
		// The statement parser adds the node to the top of the stack.
		status.stack.push(branch);
		parse_panic_or_todo(word, status);
		status.stack.pop();
	} else {
		accept("continue", status);
		branch.statements.push(new ContinueNode(start));
	}
	return branch;
}
