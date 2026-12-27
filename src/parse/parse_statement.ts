import add_error from "../add_error.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AssignmentNode from "../nodes/AssignmentNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import GroupedNode from "../nodes/GroupedNode.ts";
import IndexNode from "../nodes/IndexNode.ts";
import LetNode from "../nodes/LetNode.ts";
import NestedBlockNode from "../nodes/NestedBlockNode.ts";
import NullAccessNode from "../nodes/NullAccessNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import UnsafeBlockNode from "../nodes/UnsafeBlockNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import parse_access from "./parse_access.ts";
import parse_async_block from "./parse_async_block.ts";
import parse_bitset from "./parse_bitset.ts";
import parse_break_or_continue from "./parse_break_or_continue.ts";
import parse_declaration from "./parse_declaration.ts";
import parse_destroy from "./parse_destroy.ts";
import parse_enum from "./parse_enum.ts";
import parse_expression, { paren_after_call } from "./parse_expression.ts";
import parse_extend from "./parse_extend.ts";
import parse_for_loop from "./parse_for_loop.ts";
import parse_function from "./parse_function.ts";
import parse_function_call_parameter from "./parse_function_call_parameter.ts";
import parse_if_else from "./parse_if_else.ts";
import parse_import from "./parse_import.ts";
import parse_match, { parse_try } from "./parse_match.ts";
import parse_named_type, { starts_named_type } from "./parse_named_type.ts";
import parse_panic_or_todo from "./parse_panic_or_todo.ts";
import parse_pragma_error from "./parse_pragma_error.ts";
import parse_pragma_for from "./parse_pragma_for.ts";
import parse_pragma_if, { parse_pragma_switch } from "./parse_pragma_if.ts";
import parse_raw from "./parse_raw.ts";
import parse_return from "./parse_return.ts";
import parse_struct from "./parse_struct.ts";
import parse_switch from "./parse_switch.ts";
import parse_trait from "./parse_trait.ts";
import parse_visibility from "./parse_visibility.ts";
import parse_while_loop from "./parse_while_loop.ts";
import parse_with from "./parse_with.ts";
import type ParseStatus from "./ParseStatus.ts";
import accept from "./utils/accept.ts";
import add_to_parent from "./utils/add_to_parent.ts";
import class_retired_error from "./utils/class_retired_error.ts";
import consume from "./utils/consume.ts";
import continue_access from "./utils/continue_access.ts";
import default_visibility from "./utils/default_visibility.ts";
import expect from "./utils/expect.ts";
import {
	foreign_function_keyword,
	foreign_increment,
	foreign_let,
	foreign_short_declaration,
	foreign_ternary,
} from "./utils/foreign_idioms.ts";
import get_index from "./utils/get_index.ts";
import parse_attributes, { attributes_target_allowed } from "./utils/parse_attributes.ts";
import parse_enum_case_decl from "./utils/parse_enum_case_decl.ts";
import peek_current from "./utils/peek_current.ts";
import private_retired_error from "./utils/private_retired_error.ts";

export default function parse_statement(status: ParseStatus) {
	while (true) {
		const value = peek_current(status);
		if (!value) {
			break;
		}

		// First check for a keyword (var, if, switch, etc), then check for a
		// following operator (=, +, etc)
		switch (value) {
			case "file_marker": {
				// A `// file://` boundary injected by the joiner/library
				// builder (docs/SCOPING.md). parse() builds the file table
				// from the token stream before parsing; here it just needs to
				// step over the marker so the next statement parses.
				consume(status);
				break;
			}
			case "import": {
				parse_import(status);
				break;
			}
			case "pub":
			case "private":
			case "internal": {
				parse_visibility(value, status);
				break;
			}
			case "const":
			case "var":
			case "view":
			case "ref":
			case "mv": {
				if (value === "mv") {
					// `mv` doubles as the declared-ownership modifier
					// (`mv struct X` / `mv enum X`). When the next token is a
					// type-declaration keyword, parse the type declaration;
					// otherwise `mv` is the transfer binding prefix. The bare
					// form and the modifier-before-visibility form
					// (`mv pub struct`) land here; `pub mv struct` goes
					// through parse_visibility's own arm.
					// `mv error = X()` is a binding named with a keyword (the
					// declaration reports the reserved word), not a type.
					const kind =
						status.tokens[status.i + 2]?.value === "="
							? undefined
							: status.tokens[status.i + 1]?.value;
					if (kind === "struct") {
						consume(status);
						parse_struct(default_visibility(status), status, true);
						break;
					}
					if (kind === "enum") {
						consume(status);
						parse_enum(default_visibility(status), status, true);
						break;
					}
					if (kind === "error") {
						// `mv error E { ... }` — an owning error enum (mv payload
						// rules apply per the enum verifier).
						consume(status);
						parse_enum(default_visibility(status), status, true, true);
						break;
					}
					if (kind === "pub" || kind === "private" || kind === "internal") {
						const kind2 =
							status.tokens[status.i + 3]?.value === "="
								? undefined
								: status.tokens[status.i + 2]?.value;
						if (kind2 === "struct" || kind2 === "enum" || kind2 === "error") {
							if (kind === "private") {
								// `mv private struct` — the retired keyword is one
								// token after `mv`; report there, then continue as
								// the unmarked form.
								private_retired_error(status, status.tokens[status.i + 1].i);
							}
							consume(status); // mv
							consume(status); // visibility
							if (kind2 === "struct") {
								parse_struct(kind as "pub" | "private" | "internal", status, true);
							} else {
								parse_enum(kind as "pub" | "private" | "internal", status, true, kind2 === "error");
							}
							break;
						}
					}
				}
				parse_declaration(default_visibility(status), value, status);
				break;
			}
			case "readonly": {
				parse_declaration(default_visibility(status), "var", status, true);
				break;
			}
			case "struct": {
				parse_struct(default_visibility(status), status);
				break;
			}
			case "class": {
				// STRUCT_PLAN_3 Phase R: `class` has retired — one clear
				// error, then the declaration continues as a `mv
				// struct` (no cascade).
				class_retired_error(status);
				parse_struct(default_visibility(status), status, true);
				break;
			}
			case "extend": {
				parse_extend(default_visibility(status), status);
				break;
			}
			case "enum": {
				parse_enum(default_visibility(status), status);
				break;
			}
			case "error": {
				// ERRORS_PLAN: `error FetchError { ... }` — an always-checked,
				// `!`-eligible enum declaration.
				parse_enum(default_visibility(status), status, false, true);
				break;
			}
			case "checked": {
				// Contextual modifier: `checked enum/bitset …` or
				// `checked pub enum/bitset …`. Anything else (e.g. `checked = 5`,
				// `checked.foo()`) falls through to the expression path, so
				// `checked` stays usable as a name.
				const next = status.tokens[status.i + 1]?.value;
				if (next === "enum") {
					parse_enum(default_visibility(status), status);
				} else if (next === "bitset") {
					parse_bitset(default_visibility(status), status);
				} else if (next === "pub" || next === "private" || next === "internal") {
					consume(status);
					parse_visibility(next, status);
				} else {
					parse_statement_start(status);
				}
				break;
			}
			case "bitset": {
				parse_bitset(default_visibility(status), status);
				break;
			}
			case "type": {
				// Contextual: `type Month = ...` names a type; any other
				// `type` is a name.
				if (starts_named_type(status, status.i)) {
					parse_named_type(default_visibility(status), status);
				} else {
					parse_statement_start(status);
				}
				break;
			}
			case "trait": {
				parse_trait(default_visibility(status), status);
				break;
			}
			case "func": {
				parse_function(default_visibility(status), status);
				break;
			}
			case "final": {
				// Contextual: `final func …` is a finisher; any other `final` is
				// an ordinary name.
				if (status.tokens[status.i + 1]?.value === "func") {
					consume(status);
					parse_function(default_visibility(status), status, undefined, false, false, false, true);
				} else {
					parse_statement_start(status);
				}
				break;
			}
			case "inline": {
				consume(status);
				if (peek_current(status) === "unsafe") {
					consume(status);
					if (peek_current(status) === "func") {
						parse_function(default_visibility(status), status, undefined, true, false, true);
					} else {
						add_error(
							status,
							"expected_func_after_unsafe",
							"Expected func after unsafe",
							get_index(status),
						);
					}
				} else if (peek_current(status) === "func") {
					parse_function(default_visibility(status), status, undefined, true);
				} else {
					add_error(
						status,
						"expected_func_after_inline",
						"Expected func after inline",
						get_index(status),
					);
				}
				break;
			}
			case "foreign": {
				consume(status);
				if (peek_current(status) === "func") {
					parse_function(default_visibility(status), status, undefined, false, true);
				} else {
					add_error(
						status,
						"expected_func_after_foreign",
						"Expected func after foreign",
						get_index(status),
					);
				}
				break;
			}
			case "unsafe": {
				// Lockdown boundary check for BLOCKS lives here; the function
				// forms are checked in parse_function.
				const unsafe_start = get_index(status);
				consume(status);
				if (peek_current(status) === "func" || peek_current(status) === "inline") {
					if (peek_current(status) === "inline") {
						consume(status);
						if (peek_current(status) === "func") {
							parse_function(default_visibility(status), status, undefined, true, false, true);
						} else {
							add_error(
								status,
								"expected_func_after_inline",
								"Expected func after inline",
								get_index(status),
							);
						}
					} else {
						parse_function(default_visibility(status), status, undefined, false, false, true);
					}
				} else if (peek_current(status) === "{") {
					if (status.unsafe_boundary === undefined || unsafe_start < status.unsafe_boundary) {
						add_error(
							status,
							"unsafe_reserved",
							`'unsafe' is reserved for the System library — raw pointer manipulation is not available to user code`,
							unsafe_start,
						);
					}
					accept("{", status);
					const unsafe_block = new UnsafeBlockNode(unsafe_start, []);
					// Register the block in its parent BEFORE pushing it on the
					// stack, so statements inside attach to the block itself.
					add_to_parent(unsafe_block, "Unsafe block", status);
					status.stack.push(unsafe_block);
					while (peek_current(status) !== "}" && peek_current(status) !== undefined) {
						parse_statement(status);
					}
					expect("}", status);
					status.stack.pop();
				} else {
					add_error(
						status,
						"expected_func_after_unsafe",
						"Expected func or { after unsafe",
						get_index(status),
					);
				}
				break;
			}
			case "#": {
				// #init / #destroy — special struct functions
				const next = status.tokens[status.i + 1]?.value;
				if (next === "if" || next === "switch") {
					// Compile-time conditionals (docs/COMPTIME.md stage
					// 1): `#if META.arch == "c" { ... } else { ... }` and the
					// `#switch { case ... }` multi-arm form. The checker folds
					// both before checking — only the matching arm's
					// statements survive to codegen.
					const pragma = next === "if" ? parse_pragma_if(status) : parse_pragma_switch(status);
					// Struct/trait bodies have no statement list to splice
					// into: the pragma attaches to the type as a MEMBER
					// pragma — the selected arm's fields/methods distribute
					// into the body at the check-time fold (the stage-3
					// slot).
					const pragma_parent = status.stack.at(-1);
					if (
						pragma_parent?.node_type === "struct" ||
						pragma_parent?.node_type === "trait" ||
						pragma_parent?.node_type === "enum"
					) {
						const pragma_owner = pragma_parent as { member_pragmas?: BaseNode[] };
						if (!pragma_owner.member_pragmas) pragma_owner.member_pragmas = [];
						pragma_owner.member_pragmas.push(pragma);
					} else {
						add_to_parent(pragma, "Compile-time conditional", status);
					}
				} else if (next === "for") {
					// Compile-time field loop (stage 2): `#for field of
					// META.info(T).fields { ... }` — unrolled at check time,
					// deferred while T is an unbound type parameter.
					const loop = parse_pragma_for(status);
					// Struct/trait bodies: a MEMBER loop — each iteration
					// generates fields/methods into the body (expanded at
					// the type's own check).
					const loop_parent = status.stack.at(-1);
					if (
						loop_parent?.node_type === "struct" ||
						loop_parent?.node_type === "trait" ||
						loop_parent?.node_type === "enum"
					) {
						const loop_owner = loop_parent as { member_pragmas?: BaseNode[] };
						if (!loop_owner.member_pragmas) loop_owner.member_pragmas = [];
						loop_owner.member_pragmas.push(loop);
					} else {
						add_to_parent(loop, "Compile-time for", status);
					}
				} else if (next === "error") {
					// User compile-error directive (Comptime II): `#error
					// "message"`. The checker reports the message when the
					// statement walk reaches the node — an `#error` inside a
					// dead `#if` arm never fires, so it can be target-gated.
					parse_pragma_error(status);
				} else if (next === "raw") {
					// Raw code block: `#raw { ... }`, `#raw("c") { ... }`,
					// `#raw("c", "file") { ... }`. Target selection is the
					// `#if META.arch` fold; the opener names the block's own
					// dialect/scope (src/parse/parse_raw.ts).
					parse_raw(status);
				} else if (next === "init") {
					consume(status); // consume #
					consume(status); // consume init
					parse_function(default_visibility(status), status, "#init");
				} else if (next === "destroy") {
					consume(status); // consume #
					consume(status); // consume destroy
					parse_destroy(default_visibility(status), status, "#destroy");
				} else if (next === "handle") {
					// The Handle construction hook: declares that a copyable
					// `<Name>Handle` twin is synthesized from this struct —
					// same public bare-self methods, one `handle` field, no
					// `#destroy` (copies never release; the owner does).
					// Like #init/#destroy, a lifecycle marker —
					// the body is a declaration, not user code.
					consume(status); // consume #
					consume(status); // consume handle
					parse_destroy(default_visibility(status), status, "#handle");
				} else {
					add_error(
						status,
						"expected_pragma",
						`Expected #if, #switch, #init, #destroy or #handle`,
						get_index(status),
					);
					consume(status);
				}
				break;
			}
			case "@": {
				// Attributes (stage 3): `@Name("x"), @Type("t")` on the
				// line(s) before a struct/field/function declaration.
				// Collected here; the declaration's parser consumes them via
				// take_attributes and attaches them to the node.
				const attrs = parse_attributes(status);
				const target = peek_current(status);
				if (!attributes_target_allowed(target)) {
					add_error(
						status,
						"expected_struct_field",
						"Expected a struct, field or function declaration after attributes",
						get_index(status),
					);
					status.pending_attributes = undefined;
				} else {
					status.pending_attributes = attrs;
				}
				break;
			}
			case "case": {
				// `case <name>` / `case #{c.name}(T p)` — an enum CASE
				// declaration, legal only inside an enum body's pragma arms
				// (`#for c of META.info(E2).cases { case #{c.name} }`): the
				// enum's expansion resolves the name and appends the case. A
				// `case` outside an enum body is a loud error. (Switch bodies
				// never reach parse_statement — parse_switch reads its own
				// cases — so this branch is unambiguous.)
				const on_enum = status.stack.some((n) => n.node_type === "enum");
				if (!on_enum) {
					add_error(
						status,
						"case_outside_enum",
						"case declarations belong inside enum bodies",
						get_index(status),
					);
					consume(status); // case
					break;
				}
				const decl = parse_enum_case_decl(status);
				add_to_parent(decl, "Enum case", status);
				break;
			}
			case "if": {
				const if_else = parse_if_else(status);
				if_else.in_statement_position = true;
				add_to_parent(if_else, "If expression", status);
				break;
			}
			case "match": {
				const match_node = parse_match(status);
				match_node.in_statement_position = true;
				add_to_parent(match_node, "Match expression", status);
				break;
			}
			case "try": {
				const try_node = parse_try(status);
				try_node.is_statement = true;
				add_to_parent(try_node, "Try expression", status);
				break;
			}
			case "switch": {
				const switch_node = parse_switch(status);
				switch_node.is_statement = true;
				add_to_parent(switch_node, "Switch expression", status);
				break;
			}
			case "else": {
				return;
			}
			case "for": {
				parse_for_loop(status);
				break;
			}
			case "while": {
				parse_while_loop(status);
				break;
			}
			case "break":
			case "continue": {
				parse_break_or_continue(value, status);
				break;
			}
			case "panic":
			case "todo": {
				parse_panic_or_todo(value, status);
				break;
			}
			case "->":
			case "let": {
				// `let x = …` is a binding from another language: report it
				// and parse it as the const/var declaration it meant.
				const binding = value === "let" ? foreign_let(status) : undefined;
				if (binding) {
					parse_declaration(default_visibility(status), binding, status);
					break;
				}
				// Full `let`/`->` symmetry: `let` yields a block branch's
				// value (the twin of `return` in a lambda body); `->`
				// introduces a ONE-LINE branch value, so a statement-level
				// `->` is the one mistake — named, and recovered as `let`
				// so the enclosing branch still sees its yield.
				const yield_start = get_index(status);
				if (value === "->") {
					add_error(
						status,
						"arrow_does_not_yield_block",
						`'->' doesn't yield a block — use 'let' for a branch value, or 'return' in a function body`,
						yield_start,
					);
				}
				accept(value, status);
				const expr = parse_expression(status);
				const ret = new LetNode(get_index(status), expr);
				add_to_parent(ret, "Let expression", status);
				break;
			}
			case "=>": {
				// `=>` is the LAMBDA introducer — never a statement. The old
				// dispatch substituted it for `return`; name the fix and
				// recover as a return of the expression (no cascades).
				add_error(
					status,
					"arrow_introduces_lambda",
					`'=>' introduces a lambda — use 'return' to return a value`,
					get_index(status),
				);
				accept("=>", status);
				parse_return(status);
				break;
			}
			case "return": {
				parse_return(status);
				break;
			}
			case "raw": {
				// `raw` is a CONTEXTUAL keyword: an ordinary identifier here
				// (`var raw = …`, a field/param named `raw`). Raw BLOCKS arrive
				// as `#raw { ... }` (dispatched from the `#` case).
				parse_statement_start(status);
				break;
			}
			case "raw_legacy": {
				// The historic ``` fence: the tokenizer still isolates the body
				// so the stream stays in sync, but blocks are now `#raw { }`.
				const legacy_start = get_index(status);
				consume(status); // the marker
				consume(status); // the body
				add_error(
					status,
					"raw_fence_removed",
					'raw blocks now use \'#raw { ... }\' — the ``` fence is gone (dialect/scope go on the opener: #raw("c", "file"))',
					legacy_start,
				);
				break;
			}
			case "async": {
				parse_async_block(status);
				break;
			}
			case "with": {
				// Contextual: `with(target) { … }` / `with(target) (ref v) { … }`
				// is the critical-section block; any other `with` is a name.
				if (status.tokens[status.i + 1]?.value === "(") {
					parse_with(status);
				} else {
					parse_statement_start(status);
				}
				break;
			}
			case "{": {
				// A bare nested block statement: a plain lexical scope whose
				// declarations die (and whose scope-exit destroys run) at the
				// closing brace — the honest form of the `if true { … }`
				// workaround for early mv releases.
				const block_start = get_index(status);
				consume(status); // {
				const block = new NestedBlockNode(block_start);
				// Register the block in its parent BEFORE pushing it on the
				// stack, so statements inside attach to the block itself.
				add_to_parent(block, "Block", status);
				status.stack.push(block);
				parse_statement(status);
				expect("}", status);
				status.stack.pop();
				break;
			}
			case "}": {
				return;
			}
			default: {
				if (foreign_function_keyword(status)) break;
				parse_statement_start(status);
				break;
			}
		}
	}
}

function parse_statement_start(status: ParseStatus) {
	if (peek_current(status) === "?") {
		// The tail of a C conditional used as a statement (`ok ? f() : g()`):
		// the condition already parsed as its own statement.
		foreign_ternary(status, () => parse_expression(status));
		return;
	}
	const start = get_index(status);
	const value = consume(status);
	let node: BaseNode;
	if (value === "(") {
		// A statement that begins with a parenthesized expression (e.g.
		// `(ptr)[i] = v` in unsafe code). Parse the group, then enter the
		// postfix loop so indexing/assignment on it parses identically to a
		// named value.
		node = new GroupedNode(start, parse_expression(status));
		expect(")", status);
	} else {
		node = new ValueNode(start, value);
	}
	while (true) {
		const current_value = peek_current(status);
		switch (current_value) {
			case ".": {
				accept(".", status);
				node = continue_access(node, parse_access(value, status));
				break;
			}
			case "?.": {
				// ERRORS_PLAN nullable chaining at statement start — mirrors
				// parse_expression's postfix case (a `name(` member is a
				// method-call hop).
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
				node = new NullAccessNode(node.start, node, access);
				break;
			}
			case "[": {
				// Postfix indexing `p[i]` (unsafe pointer element access) —
				// mirrors parse_expression so `p[i] = v` and `p[i].field = v`
				// parse as assignment statements.
				accept("[", status);
				const index = parse_expression(status, false);
				expect("]", status);
				node = new IndexNode(node.start, node, index);
				break;
			}
			case "(": {
				if (paren_after_call(node, status)) {
					add_to_parent(node, node_name(node), status);
					return;
				}
				accept("(", status);
				// Use the parsed ValueNode's value as the call name when it
				// differs from the initial peek (e.g. shorthand `.fixed(50)`).
				const call_name = node.node_type === "value" ? (node as ValueNode).value : value;
				const func = new FunctionCallNode(node.start, call_name);
				if (node.node_type === "value") func.qualifier = (node as ValueNode).qualifier;
				if (peek_current(status) !== ")") {
					parse_function_call_parameter(func, status);
				}
				expect(")", status);
				node = func;
				break;
			}
			case "!": {
				// ERRORS_PLAN: postfix `!` propagation at statement position
				// (`close(path)!`) — this statement-start postfix loop is
				// separate from parse_expression's; the case must exist in
				// both.
				accept("!", status);
				node = new OperationNode(node.start, "p!", node, node);
				break;
			}
			case "=": {
				accept("=", status);
				const rhs = parse_expression(status);
				// `_ = expr` is the discard statement: the same binding as
				// `var _ = expr` (an owned value is destroyed right there).
				if (
					node.node_type === "value" &&
					(node as ValueNode).value === "_" &&
					!(node as ValueNode).qualifier
				) {
					const discard = new DeclarationNode(node.start, "private", "var", "_", undefined, rhs);
					discard.name_start = node.start;
					node = discard;
					break;
				}
				const assign = new AssignmentNode(node.start, node, rhs);
				if (peek_current(status) === "swap") {
					consume(status);
					assign.swap = parse_expression(status);
				}
				node = assign;
				break;
			}
			case "+=":
			case "-=":
			case "*=":
			case "/=":
			case "%=": {
				const op = current_value;
				accept(op, status);
				const rhs = parse_expression(status);
				node = new AssignmentNode(node.start, node, rhs, op);
				break;
			}
			case "+":
			case "-": {
				// `x++` / `x--`: reported, then parsed as `x += 1`.
				const op = foreign_increment(status);
				if (op) {
					node = new AssignmentNode(node.start, node, new ValueNode(node.start, "1"), op);
					break;
				}
				add_to_parent(node, node_name(node), status);
				return;
			}
			case ":": {
				// Go's `x := …`: reported, then parsed as an assignment.
				if (foreign_short_declaration(status)) {
					node = new AssignmentNode(node.start, node, parse_expression(status));
					break;
				}
				add_to_parent(node, node_name(node), status);
				return;
			}
			default: {
				add_to_parent(node, node_name(node), status);
				return;
			}
		}
	}
}

function node_name(node: BaseNode) {
	switch (node.node_type) {
		case "declare": {
			return "Declaration";
		}
		case "assign": {
			return "Assignment";
		}
		default: {
			return node.node_type;
		}
	}
}
