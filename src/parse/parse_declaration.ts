import add_error from "../add_error.ts";
import { RESERVED_WORDS } from "../keywords.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import type BlockNode from "../nodes/BlockNode.ts";
import { is_value_node } from "../nodes/check_node_type.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import type GroupedNode from "../nodes/GroupedNode.ts";
import ParameterNode from "../nodes/ParameterNode.ts";
import ReturnNode from "../nodes/ReturnNode.ts";
import StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import parse_expression from "./parse_expression.ts";
import { anonymous_function_body_start } from "./parse_expression.ts";
import parse_statement from "./parse_statement.ts";
import parse_type from "./parse_type.ts";
import type ParseStatus from "./ParseStatus.ts";
import accept from "./utils/accept.ts";
import check_missing_return from "./utils/check_missing_return.ts";
import consume from "./utils/consume.ts";
import consume_comptime_name from "./utils/consume_comptime_name.ts";
import consume_name from "./utils/consume_name.ts";
import default_visibility from "./utils/default_visibility.ts";
import expect from "./utils/expect.ts";
import get_index from "./utils/get_index.ts";
import own_array_param from "./utils/own_array_param.ts";
import { take_attributes } from "./utils/parse_attributes.ts";
import parse_constraint from "./utils/parse_constraint.ts";
import {
	adopt_func_param_type,
	at_func_type,
	parse_func_type,
	parse_func_type_signature,
	parse_signature_params,
	reject_void_type,
} from "./utils/parse_func_type.ts";
import peek_current from "./utils/peek_current.ts";

export default function parse_declaration(
	visibility: "pub" | "private" | "internal",
	declaration: "const" | "var" | "mv" | "view" | "ref",
	status: ParseStatus,
	is_readonly = false,
) {
	const start = get_index(status);
	accept(visibility, status);
	// A `readonly` field parses as a `var` declaration (same storage and
	// codegen) carrying an extra flag; only the keyword token differs.
	const keyword = is_readonly ? "readonly" : declaration;

	// Detect destructuring: `var [a, b, ...] = expr`
	// Look ahead: if the bracketed names are followed by `=`, treat as destructuring.
	if (
		peek_current(status) === keyword &&
		status.tokens[status.i + 1]?.value === "[" &&
		looks_like_destructuring(status, status.i + 1)
	) {
		const strayed = take_attributes(status);
		if (strayed) {
			add_error(
				status,
				"attributes_not_supported_destructuring",
				"Attributes are not supported on destructuring declarations",
				start,
			);
		}
		accept(keyword, status);
		parse_destructuring(visibility, declaration, start, status);
		return;
	}

	const decl = new DeclarationNode(start, visibility, declaration, "");
	const attrs = take_attributes(status);
	if (attrs) {
		const parent = status.stack.at(-1);
		if (parent?.node_type === "struct" || parent?.node_type === "trait") {
			// A struct/trait field — the motivating attach target (JSON
			// renames, SQL column types), surfaced via META.
			decl.attrs = attrs;
		} else {
			add_error(
				status,
				"attributes_not_supported_local",
				"Attributes are not supported on local declarations",
				start,
			);
		}
	}
	decl.is_readonly = is_readonly;
	decl.is_view_keyword = declaration === "view";
	decl.is_ref_binding = declaration === "ref";
	status.stack.push(decl);

	decl.keyword_start = get_index(status);
	decl.keyword_text = keyword;
	accept(keyword, status);
	// `var mv T name = ...` — `mv` after `var` is the ownership modifier, not
	// a type name (`mv` is reserved; no type can be named it). Rewrite the
	// declaration to the canonical `mv T name = ...` spelling so the same
	// ownership semantics apply and the type substitutes normally. Without
	// this the parser silently read `mv` as the TYPE and `T` as the name,
	// leaving the real name's initializer as a dangling assignment — inside a
	// folded-constant generic arm (never generically checked) that emitted
	// `mv T;` + `v = ...` as garbage C. Guarded on the next token so
	// `var mv = 5` still reports `mv` as a reserved name.
	const after_var = status.tokens[status.i + 1]?.value;
	if (
		declaration === "var" &&
		!is_readonly &&
		peek_current(status) === "mv" &&
		after_var !== undefined &&
		after_var !== "=" &&
		after_var !== ":"
	) {
		consume(status);
		decl.declaration = "mv";
	}
	if (peek_current(status) === "func") {
		parse_function_type_declaration(decl, status);
	} else if (peek_current(status) === "#") {
		// Comptime splices in the type/name positions. Two shapes:
		//  (a) `var #{field.name} = 0` — the splice IS the name (the type
		//      is inferred from the default);
		//  (b) `var #{field.type.name} #{field.name} = 0` — a TYPE splice
		//      (mirror the source field's type) followed by the name —
		//      another splice, or a plain word.
		// No annotation was written, so the declaration carries no
		// type_start (the redundant-annotation lint keys on it).
		const first_i = status.i;
		const first = consume_comptime_name(status) ?? "";
		const after = peek_current(status) ?? "";
		const after_is_word = /^[A-Za-z_]\w*$/.test(after);
		if (after_is_word || ["#", "?", "[", "<"].includes(after)) {
			// Shape (b): the first splice is the declaration's TYPE.
			status.i = first_i;
			decl.type = parse_type(status);
			decl.type_start = undefined;
			decl.name_start = get_index(status);
			const name_splice = consume_comptime_name(status);
			if (name_splice !== undefined) {
				decl.comptime_name = name_splice;
				decl.name = "";
			} else {
				decl.name = consume_name(status);
			}
		} else {
			// Shape (a): the splice is the name.
			decl.comptime_name = first;
			decl.name = "";
			decl.type = new Type("");
			decl.type_start = undefined;
		}
		// Field constraint: `var #{field.type.name} #{field.name}: ...`
		if (accept(":", status)) {
			decl.constraint = parse_constraint(status, false);
		}
		if (accept("=", status)) {
			decl.value = parse_expression(status);
			if (decl.value && !decl.type.name && is_value_node(decl.value)) {
				decl.type = decl.value.type;
			}
		}
	} else {
		// Try parsing a type, and backtrack if it turns out to be the name
		const saved_i = status.i;
		const saved_errors_length = status.errors.length;
		decl.type_start = get_index(status);
		decl.type = parse_type(status);
		const is_func_alias = decl.type.name === "func";
		if (is_func_alias) {
			// The keyword spelling `var func (...) name`: the signature
			// lives on the declaration, not the Type, so every checker and
			// build path is shared. A nullable marker (`var func? (...)`)
			// keeps a nullable `func` type so null checks/narrowing see it.
			decl.func_params = decl.type.func_params ?? [];
			decl.func_return_type = decl.type.func_return_type;
			if (decl.type.is_nullable) {
				const nullable_marker = new Type("func");
				nullable_marker.is_nullable = true;
				decl.type = nullable_marker;
			} else {
				decl.type = new Type("");
			}
		}

		// If the next token is '=' or EOF, what we parsed was actually the name
		if (peek_current(status) === "=" || status.i >= status.tokens.length) {
			// `var view <name> =` (or `ref`): parse_type consumed the modifier
			// prefix then the name token. The name it swallowed IS the variable
			// name — keep the modifier on the still-to-be-inferred type rather
			// than re-consuming the modifier as the name.
			const modifier = status.tokens[saved_i]?.value;
			if ((modifier === "view" || modifier === "ref") && decl.type.name) {
				decl.name = decl.type.name;
				decl.name_start = saved_i + 1;
				if (RESERVED_WORDS.has(decl.name)) {
					add_error(
						status,
						"reserved_word",
						`'${decl.name}' is a reserved word and cannot be used as a name`,
						status.tokens[saved_i + 1]?.i ?? 0,
					);
				}
				const inferred = new Type("");
				if (modifier === "view") inferred.is_view = true;
				// `var ref x = …` is `ref x = …`.
				else decl.is_ref_binding = true;
				decl.type = inferred;
				decl.type_start = undefined;
			} else {
				status.i = saved_i;
				status.errors.length = saved_errors_length;
				decl.type = new Type("");
				decl.type_start = undefined;
				decl.name_start = get_index(status);
				const splice = consume_comptime_name(status);
				if (splice !== undefined) {
					decl.comptime_name = splice;
					decl.name = "";
				} else {
					decl.name = consume_name(status);
				}
			}
		} else {
			decl.name_start = get_index(status);
			const splice = consume_comptime_name(status);
			if (splice !== undefined) {
				decl.comptime_name = splice;
				decl.name = "";
			} else {
				decl.name = consume_name(status);
			}
		}

		// Parse field/variable constraint: var int x: x > 5
		if (accept(":", status)) {
			decl.constraint = parse_constraint(status, false);
		}

		if (accept("=", status)) {
			// An inferred binding (`const h = (int x, out int) => x * 2`)
			// names its lambda the same way: the checker gives it the
			// lambda's own signature when every part is typed.
			const is_inferred_binding =
				!decl.type.name && !decl.type.is_view && !decl.type.is_ref && !decl.comptime_name;
			if (
				(is_func_alias || is_inferred_binding) &&
				(peek_current(status) === "func" ||
					(peek_current(status) === "(" && anonymous_function_body_start(status) === "=>"))
			) {
				// A lambda initializer is parsed here (not via parse_expression)
				// so it is NAMED after the binding — the same dual-natured
				// declaration-lambda the keyword spelling produces.
				if (peek_current(status) === "func") {
					accept("func", status);
				}
				const func = parse_anonymous_function(decl.name, status);
				if (func) decl.value = func;
			} else {
				decl.value = parse_expression(status);
			}
			if (decl.value && !decl.type.name && is_value_node(decl.value)) {
				decl.type = decl.value.type;
			}
			// `var X b = mv obj.field swap <replacement>`: moving a field out
			// invalidates it, so a swap replacement is required to revalidate the
			// field (mirrors assignment/param swap).
			if (peek_current(status) === "swap") {
				accept("swap", status);
				decl.swap = parse_expression(status);
			}
		}
	}

	status.stack.pop();

	// Check type or value has been set. A function-type declaration
	// (`var func (string) run` — a func-typed variable/field) may have no
	// initializer and no `out` return, so func_params must count as "typed".
	if (!decl.type.name && !decl.value && !decl.func_return_type && !decl.func_params) {
		add_error(
			status,
			"expected_type_default",
			`Expected type or default value`,
			decl.start + keyword.length + 1,
		);
	}

	// TODO: Move this into add_to_parent somehow
	const parent = status.stack.at(-1)!;

	// `readonly` describes a field's write access, so it only makes sense on a
	// struct/class field (a local has no "outside").
	if (is_readonly && parent.node_type !== "struct") {
		add_error(
			status,
			"readonly_not_field",
			`'readonly' can only be used on a struct or class field`,
			decl.start,
		);
	}

	switch (parent.node_type) {
		case "root":
		case "func":
		case "for":
		case "while":
		case "branch":
		case "block":
		case "async_block":
		case "unsafe":
		case "pragma_if": {
			// `pragma_if` is the parse-time arm collector of a `#if` —
			// declarations inside a compile-time arm attach to the pragma
			// and move into the selected arm's block when it closes.
			(parent as BlockNode).statements.push(decl);
			break;
		}
		case "trait":
		case "struct": {
			// (A use of the struct may be checked before the struct is.)
			if (declaration === "view" && decl.type.name) decl.type.is_view = true;
			(parent as StructNode).fields.push(decl);
			break;
		}
		default: {
			add_error(status, "declaration_cannot_appear", "Declaration cannot appear here", decl.start);
		}
	}
}

function parse_function_type_declaration(decl: DeclarationNode, status: ParseStatus) {
	accept("func", status);
	// `func?` — a nullable func binding (it may hold `null`). Recorded on
	// decl.type as a nullable `func` marker once the signature has parsed;
	// non-nullable bindings keep the historical empty type (the signature
	// lives on decl.func_params / decl.func_return_type).
	const func_nullable = accept("?", status);

	if (expect("(", status)) {
		const params: ParameterNode[] = [];
		let return_type: Type | undefined;

		if (peek_current(status) !== ")") {
			parse_signature_params(params, status);
			return_type = extract_return_type(params);
		}

		if (expect(")", status)) {
			decl.name_start = get_index(status);
			decl.name = consume_name(status);
			decl.func_params = params.filter((p) => !p.type.is_return_type);
			decl.func_return_type = return_type;
			if (func_nullable) {
				decl.type = new Type("func");
				decl.type.is_nullable = true;
			}

			// Check for function body with or without `=`
			const has_equals = accept("=", status);
			if (peek_current(status) === "{") {
				// var func (params) name { body } or var func (params) name = { body }
				const func_start = get_index(status);
				const func = new FunctionNode(
					func_start,
					default_visibility(status),
					decl.name,
					new Type(""),
				);
				func.params = decl.func_params || [];
				func.return_type = decl.func_return_type || new Type("");
				accept("{", status);
				func.has_body = true;

				status.stack.push(func);
				parse_statement(status);
				expect("}", status);
				status.stack.pop();

				check_missing_return(func, status);

				decl.value = func;
			} else if (
				has_equals &&
				(peek_current(status) === "func" ||
					(peek_current(status) === "(" && anonymous_function_body_start(status) === "=>"))
			) {
				// The initializer is an anonymous function: the arrow form
				// `(params) => expr` (the lookahead confirms `=>` follows the
				// matching `)`), or the keyword block form `func (params) body`
				// (whose `func` is consumed here so parse_anonymous_function
				// sees the parameter list). Parsing it HERE (not via
				// parse_expression) names the lambda after the binding, exactly
				// like the arrow forms have always done.
				if (peek_current(status) === "func") {
					accept("func", status);
				}
				const func = parse_anonymous_function(decl.name, status);
				if (func) {
					decl.value = func;
				}
			} else if (has_equals) {
				decl.value = parse_expression(status);
			}
		}
	}
}

function extract_return_type(params: ParameterNode[]): Type | undefined {
	for (const param of params) {
		if (param.type.is_return_type) {
			return param.type;
		}
	}
	return undefined;
}

export function parse_anonymous_function(
	name: string,
	status: ParseStatus,
): FunctionNode | undefined {
	const start = get_index(status);
	if (!accept("(", status)) {
		return undefined;
	}

	const func = new FunctionNode(start, default_visibility(status), name, new Type(""));

	// EVERY anonymous function is a closure target (CLOSURE.md):
	// its definition carries the hidden env parameter, direct calls prepend
	// a NULL env, and value positions materialize a descriptor. Declaration
	// lambdas are dual-natured (direct-called under their name AND
	// value-passed), so the ABI must be uniform from the start.
	(func as unknown as { is_closure?: boolean }).is_closure = true;

	if (peek_current(status) !== ")") {
		parse_anon_function_parameter(func, status);
	}

	if (expect(")", status)) {
		if (accept("=>", status)) {
			const next = peek_current(status);
			if (next === "{") {
				// `=>` introduces an implicit-return expression only; a block
				// body must drop the arrow and use the `func` keyword.
				add_error(
					status,
					"arrow_needs_expression",
					`'=>' must be followed by an expression; remove '=>' for a block body`,
					get_index(status),
				);
				// Recover by parsing the block as the body so the token stream
				// stays in sync for later errors.
				accept("{", status);
				func.has_body = true;
				status.stack.push(func);
				parse_statement(status);
				expect("}", status);
				status.stack.pop();
			} else {
				// An expression: (a, b, out int) => a + b. Its return type is
				// inferred when no `out T` was declared (check_return_node) —
				// the same rule parse_function applies to `func f = () => e`.
				func.has_body = true;
				func.has_return = true;
				func.is_arrow_body = true;
				let return_expr = parse_expression(status);
				// Parentheses around the whole body, `=> (a + b)`, mean nothing;
				// `=> (a + b) * 2` keeps its group.
				if (return_expr.node_type === "grouped") {
					return_expr = (return_expr as GroupedNode).value;
				}
				func.statements.push(new ReturnNode(return_expr.start, return_expr));
			}

			return func;
		} else {
			// Block body (the `func` keyword form): func (a, b, out int) { return a + b }
			accept("{", status);
			func.has_body = true;

			status.stack.push(func);
			parse_statement(status);
			expect("}", status);
			status.stack.pop();

			check_missing_return(func, status);

			return func;
		}
	}

	return undefined;
}

function parse_anon_function_parameter(func: FunctionNode, status: ParseStatus) {
	const param_start = get_index(status);

	// Check for return type: `out type` — itself nestable (`out func (out int)`)
	if (accept("out", status)) {
		func.return_type_start = get_index(status);
		if (at_func_type(status)) {
			consume(status);
			func.return_type = parse_func_type(status);
		} else {
			func.return_type = parse_type(status);
			reject_void_type(func.return_type, status, func.return_type_start);
		}

		if (accept(",", status)) {
			parse_anon_function_parameter(func, status);
		}
		return;
	}

	const param = new ParameterNode(param_start, "");
	func.params.push(param);

	// Optional parameter declaration
	if (accept("var", status)) {
		param.declaration = "var";
	} else if (accept("mv", status)) {
		param.declaration = "var";
		param.is_moved = true;
	}

	// Try parsing a type, and backtrack if it turns out to be a name with default value
	const saved_i = status.i;
	const saved_errors_length = status.errors.length;
	param.type_start = get_index(status);
	if (at_func_type(status)) {
		// A func-typed lambda parameter (`(func (out int) g, out int) => ...`):
		// the recursive signature lands on the ParameterNode, then the name.
		// `func?` marks the parameter nullable.
		consume(status);
		param.type = new Type("func");
		if (accept("?", status)) {
			param.type.is_nullable = true;
		}
		parse_func_type_signature(param, status);
		param.name_start = get_index(status);
		param.name = consume_name(status);
	} else {
		param.type = parse_type(status);
		own_array_param(param);
		// A func-typed lambda parameter keeps the func-param shape
		// (signature on the ParameterNode).
		adopt_func_param_type(param, param.type);

		// If the next token is '=' or ')' or ',', what we parsed was actually the name
		const next = peek_current(status);
		if (next === "=" || next === ")" || next === "," || status.i >= status.tokens.length) {
			status.i = saved_i;
			status.errors.length = saved_errors_length;
			param.type = new Type("");
			param.type_start = undefined;
			param.name = consume_name(status);
		} else {
			param.name_start = get_index(status);
			param.name = consume_name(status);
		}
	}

	// Parameter value
	if (accept("=", status)) {
		param.default_value_start = get_index(status);
		param.default_value = parse_expression(status);
	}

	// Check type or value has been set. In an anonymous function the parameters
	// are bare names whose types are inferred from the assigned function type,
	// so an untyped parameter with a name is allowed here.
	if (!param.type.name && !param.default_value && !param.name) {
		add_error(status, "expected_type_default", `Expected type or default value`, param.start);
	}

	// Next parameter
	if (accept(",", status)) {
		parse_anon_function_parameter(func, status);
	}
}

/**
 * Look ahead from a `[` at position `start_idx` to see if this is
 * destructuring (names then `=`) vs. a tuple type declaration
 * (types then a name).
 */
function looks_like_destructuring(status: ParseStatus, start_idx: number): boolean {
	let depth = 0;
	let j = start_idx;
	while (j < status.tokens.length) {
		const v = status.tokens[j].value;
		if (v === "[") depth++;
		else if (v === "]") {
			depth--;
			if (depth === 0) {
				// Check what's after the matching ]
				const after = status.tokens[j + 1]?.value;
				return after === "=";
			}
		}
		j++;
	}
	return false;
}

/**
 * Parse `var [a, b, ...] = expr` — produces a temp declaration holding the
 * RHS value, plus one declaration per destructured binding. Each binding's
 * value is an `AccessFieldNode` marked `is_destructure`; the check pass
 * resolves it to a tuple field (`_i`), an array element (`.at(i)`), or a
 * struct/class field (`.name`) based on the right-hand side's type.
 *
 * Two binding forms are accepted:
 *   - bare name: `a` — positional (tuples/arrays) or same-named field (structs)
 *   - rename:    `field = name` — struct/class field accessed as `field`,
 *     bound to `name`
 *
 * Either form may be prefixed with `mv` (`[mv a]`, `[field = mv n]`):
 * the binding TAKES OWNERSHIP of the field (see destructure_move) instead of
 * binding a non-mv view.
 */
function parse_destructuring(
	visibility: "pub" | "private" | "internal",
	declaration: "const" | "var" | "mv" | "view" | "ref",
	start: number,
	status: ParseStatus,
) {
	expect("[", status);
	const bindings: { name: string; field: string; rename: boolean; mv: boolean }[] = [];
	let index = 0;
	while (peek_current(status) !== "]" && status.i < status.tokens.length) {
		const first = consume(status);
		let field = first;
		let name = first;
		let rename = false;
		let mv = false;
		// `mv a` — a mv binding (tuple/struct field mv-out)
		if (first === "mv" && peek_current(status) !== "=" && peek_current(status) !== "]") {
			mv = true;
			name = consume(status);
			field = name;
		} else if (peek_current(status) === "=") {
			accept("=", status);
			// `[field = mv name]` — the rename form with a mv binding
			if (peek_current(status) === "mv") {
				consume(status);
				mv = true;
			}
			name = consume_name(status);
			field = first;
			rename = true;
		} else if (RESERVED_WORDS.has(first)) {
			add_error(
				status,
				"reserved_word",
				`'${first}' is a reserved word and cannot be used as a name`,
				status.tokens[status.i - 1]?.i ?? 0,
			);
		}
		bindings.push({ name, field, rename, mv });
		index++;
		if (!accept(",", status)) break;
	}
	expect("]", status);
	expect("=", status);
	const value = parse_expression(status);

	const parent = status.stack.at(-1)!;
	const push_to_parent = (node: DeclarationNode) => {
		switch (parent.node_type) {
			case "root":
			case "func":
			case "for":
			case "while":
			case "branch":
			case "block":
			case "async_block":
			case "unsafe":
			case "pragma_if": {
				// The same statement containers a plain declaration accepts
				// (a bare `{ }` block, a `#if` arm's collector).
				(parent as BlockNode).statements.push(node);
				break;
			}
			default: {
				add_error(status, "destructuring_cannot_appear", "Destructuring cannot appear here", start);
			}
		}
	};

	// If the RHS is a simple value, access fields directly off it without
	// introducing a temporary. Otherwise create a temp. A mv binding moves
	// fields OUT of the temp (`const` storage would reject the mv-out), so
	// the temp is `var` for those.
	const value_is_simple = value.node_type === "value";
	let base_node: BaseNode;
	if (value_is_simple) {
		base_node = value;
	} else {
		const temp_counter = (status as any).__tuple_destructure_counter || 0;
		(status as any).__tuple_destructure_counter = temp_counter + 1;
		const temp_name = `_tuple_dst_${temp_counter}`;
		const any_move = bindings.some((b) => b.mv);
		const temp_decl = new DeclarationNode(
			start,
			"private",
			any_move ? "var" : "const",
			temp_name,
			new Type(""),
			value,
		);
		push_to_parent(temp_decl);
		base_node = new ValueNode(start, temp_name);
	}

	for (let i = 0; i < bindings.length; i++) {
		const binding = bindings[i];
		// `_` discards a positional binding (array/tuple) without emitting a
		// declaration. The loop index is preserved so later bindings keep
		// correct positions (e.g. `var [first, _, last] = arr`).
		if (binding.name === "_") {
			continue;
		}
		const access_field = destructure_field(start, binding.field, i);
		access_field.is_destructure_rename = binding.rename;
		access_field.destructure_move = binding.mv;
		const access = new AccessNode(start, base_node, access_field);
		access.is_moved = binding.mv;
		const name_decl = new DeclarationNode(
			start,
			visibility,
			declaration,
			binding.name,
			new Type(""),
			access,
		);
		push_to_parent(name_decl);
	}
}

/**
 * The read of one destructured name. check_access_node resolves the marker
 * from the source's type:
 *   tuple  -> `._i`      (field rewrite)
 *   array  -> `.at(i)`   (rewrite to access_func)
 *   struct -> `.field`   (as-is)
 */
export function destructure_field(start: number, field: string, index: number): AccessFieldNode {
	const access_field = new AccessFieldNode(start, field);
	access_field.is_destructure = true;
	access_field.destructure_index = index;
	return access_field;
}
