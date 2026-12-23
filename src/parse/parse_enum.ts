import add_error from "../add_error.ts";
import EnumNode from "../nodes/EnumNode.ts";
import ParameterNode from "../nodes/ParameterNode.ts";
import Type from "../nodes/Type.ts";
import parse_function from "./parse_function.ts";
import parse_statement from "./parse_statement.ts";
import type ParseStatus from "./ParseStatus.ts";
import accept from "./utils/accept.ts";
import add_to_parent from "./utils/add_to_parent.ts";
import consume from "./utils/consume.ts";
import consume_comptime_name from "./utils/consume_comptime_name.ts";
import consume_name from "./utils/consume_name.ts";
import expect from "./utils/expect.ts";
import expect_close_angle from "./utils/expect_close_angle.ts";
import get_index from "./utils/get_index.ts";
import peek_current from "./utils/peek_current.ts";

export default function parse_enum(
	visibility: "pub" | "private" | "internal",
	status: ParseStatus,
	is_owning = false,
	is_error = false,
) {
	const start = get_index(status);
	accept(visibility, status);
	if (is_owning) accept("mv", status);
	// Optional `checked` modifier between visibility and `enum`
	// (`pub checked enum Result<T, E> { ... }`). Contextual: only consumed when
	// it appears in this position, so `checked` remains usable as a name.
	const checked = accept("checked", status);
	// The kind keyword: `enum`, or `error` (ERRORS_PLAN — the third
	// specialized declaration; `error FetchError { ... }`). `checked error`
	// is redundant (error enums are always checked) and is not routed.
	if (is_error) {
		consume(status); // the `error` keyword
	} else {
		accept("enum", status);
	}
	// A comptime name splice — `enum Kind_#{w} { ... }` inside a file-scope
	// `#for` (declaration generation) — bare, or with a glued literal
	// prefix/suffix. The real name arrives at the expansion; the enum-body
	// case generation (`case #{c.name}`) is untouched by this.
	let name = "";
	let enum_comptime_name: string | undefined;
	{
		const splice = consume_comptime_name(status);
		if (splice !== undefined) {
			enum_comptime_name = splice;
		} else {
			// Type names are allowed to be keywords — the name after `enum`
			// (or the `error` form parsed here) is unambiguous (same exemption
			// as the name after `func`).
			name = consume(status);
		}
	}
	const node = new EnumNode(start, visibility, name);
	if (enum_comptime_name !== undefined) node.comptime_name = enum_comptime_name;
	node.checked = checked;
	if (is_error) node.is_error = true;
	if (is_owning) node.is_owning = true;

	// Generic type parameters: `enum Result<T, E> { ... }`
	if (accept("<", status)) {
		node.type_params.push(consume_name(status));
		while (accept(",", status)) {
			node.type_params.push(consume_name(status));
		}
		expect_close_angle(status);
	}

	// Trait conformance: `enum Shape: Stringable, Hashable { ... }`.
	if (accept(":", status)) {
		node.traits.push(consume(status));
		while (accept(",", status)) {
			node.traits.push(consume(status));
		}
	}

	if (expect("{", status)) {
		status.stack.push(node);

		while (peek_current(status) !== "}" && peek_current(status) !== undefined) {
			const case_start = get_index(status);
			if (accept("case", status)) {
				// Case names are allowed to be keywords: the name after `case`
				// in a type body is unambiguous, and every use is dot-prefixed
				// (`.todo`, `Status.todo`, match arm `case .todo`) — same
				// exemption as the names after `func` and the type keywords.
				const case_name = consume(status);
				const params: ParameterNode[] = [];

				if (accept("(", status)) {
					if (peek_current(status) !== ")") {
						const param_start = get_index(status);
						const param_type = parse_payload_type(status);
						const param_name = consume_name(status);
						params.push(new ParameterNode(param_start, param_name, param_type));

						while (accept(",", status)) {
							const p_start = get_index(status);
							const p_type = parse_payload_type(status);
							const p_name = consume_name(status);
							params.push(new ParameterNode(p_start, p_name, p_type));
						}
					}
					expect(")", status);
				}

				node.cases.push({ name: case_name, params, start: case_start });
				continue;
			}
			const next = status.tokens[status.i + 1]?.value;
			// A method (`func area = (self, out int) { ... }`, optionally
			// `pub`/`internal`): parsed like a struct method, with the enum
			// as the `self` owner.
			const current = peek_current(status);
			if (
				current === "func" ||
				((current === "pub" || current === "internal") && next === "func")
			) {
				const visibility = current === "func" ? "private" : current;
				parse_function(visibility, status);
				continue;
			}
			if (peek_current(status) === "#" && ["for", "if", "switch"].includes(next ?? "")) {
				// An enum-body pragma (`#for` generating cases, `#if`
				// selecting them) — parsed like a struct-body member pragma;
				// the arms hold `case` declarations, which parse_statement
				// accepts while an enum is on the stack.
				parse_statement(status);
				continue;
			}
			add_error(
				status,
				"expected_case_declaration",
				"expected a case declaration, a method or a compile-time pragma",
				get_index(status),
			);
			consume(status);
		}

		expect("}", status);
		status.stack.pop();

		add_to_parent(node, "Enum", status);
	}
}

/**
 * A case payload's type: one type token (a name, or a comptime `#{...}`
 * splice in a generated case) with an optional array `[]` and nullable `?`
 * suffix (`int? code`, `string[] lines`, `int[]? xs`). A nullable or array
 * payload lowers through a wrapper struct (check_enum_node), like a generic
 * enum's `Option<int?>`.
 */
function parse_payload_type(status: ParseStatus): Type {
	const start = get_index(status);
	const type = new Type(consume_comptime_name(status) ?? consume(status));
	type.start = start;
	if (peek_current(status) === "[") {
		accept("[", status);
		expect("]", status);
		type.is_array = true;
	}
	if (accept("?", status)) {
		if (type.is_array) type.is_nullable_array = true;
		else type.is_nullable = true;
	}
	return type;
}
