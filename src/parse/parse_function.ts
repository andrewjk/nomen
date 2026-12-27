import add_error from "../add_error.ts";
import type AssignmentNode from "../nodes/AssignmentNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import type BlockNode from "../nodes/BlockNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import ParameterNode from "../nodes/ParameterNode.ts";
import ReturnNode from "../nodes/ReturnNode.ts";
import StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import parse_expression from "./parse_expression.ts";
import parse_statement from "./parse_statement.ts";
import parse_type, { make_result_type, parse_error_set } from "./parse_type.ts";
import type ParseStatus from "./ParseStatus.ts";
import accept from "./utils/accept.ts";
import check_missing_return from "./utils/check_missing_return.ts";
import consume from "./utils/consume.ts";
import consume_comptime_name from "./utils/consume_comptime_name.ts";
import consume_name from "./utils/consume_name.ts";
import expect from "./utils/expect.ts";
import expect_close_angle from "./utils/expect_close_angle.ts";
import get_index from "./utils/get_index.ts";
import own_array_param from "./utils/own_array_param.ts";
import { take_attributes } from "./utils/parse_attributes.ts";
import parse_constraint, { usable_constraint } from "./utils/parse_constraint.ts";
import {
	adopt_func_param_type,
	at_func_type,
	parse_func_type,
	parse_func_type_signature,
	reject_void_type,
} from "./utils/parse_func_type.ts";
import peek_current from "./utils/peek_current.ts";
import peek_next from "./utils/peek_next.ts";

/** An identifier-shaped token value — the cheap gate for `type T` / `T: type`. */
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** The `#`-lifecycle names a `func #<name>` spelling may declare (`#op_*`
 *  is the open-ended fifth family, checked separately). Anything else
 *  after `#` in a name position is a comptime name splice. */
const LIFECYCLE_NAMES = new Set(["init", "destroy", "handle"]);

export default function parse_function(
	visibility: "pub" | "private" | "internal",
	status: ParseStatus,
	name_override?: string,
	is_inline?: boolean,
	is_foreign?: boolean,
	is_unsafe?: boolean,
	is_final?: boolean,
) {
	const start = get_index(status);
	if (name_override) {
		accept(name_override, status);
	} else {
		accept(visibility, status);
		accept("func", status);
	}
	// Function/method names are allowed to be keywords: the name after `func`
	// is unambiguous, and calls always go through `.name(...)` access (e.g.
	// `Regex.match(...)`), which parses in its own unambiguous position.
	let name = name_override || "";
	let comptime_name: string | undefined;
	const name_start = get_index(status);
	if (!name_override) {
		if (
			peek_current(status) === "#" &&
			(LIFECYCLE_NAMES.has(status.tokens[status.i + 1]?.value ?? "") ||
				(status.tokens[status.i + 1]?.value ?? "").startsWith("op_"))
		) {
			// A `#`-lifecycle or operator name (`#init`, `#op_eq`, ...).
			consume(status); // #
			name = `#${consume(status)}`;
		} else if (
			peek_current(status) === "#" &&
			/^[A-Za-z_]\w*$/.test(status.tokens[status.i + 1]?.value ?? "") &&
			status.tokens[status.i + 1].i === status.tokens[status.i].i + 1
		) {
			// `func #frob`: a `#` name glued to a word that isn't one of the
			// members above. Say so once and keep the name, rather than reading
			// it as a broken `#{...}` splice (whose follow-on errors bury it).
			const start = get_index(status);
			consume(status); // #
			const word = consume(status);
			add_error(
				status,
				"unknown_hash_member",
				`'#${word}' isn't a member the compiler knows — the '#' members are #init, #destroy, #handle and the #op_ operators (a name splice is '#{dotted.path}')`,
				start,
			);
			name = `#${word}`;
		} else {
			// A comptime name splice — `func #{field.name} = ...` or a glued
			// prefix/suffix template (`func get_#{field.name}`) inside a `#for`
			// arm (member/type generation). The method's real name arrives at
			// the expansion; the template rides `comptime_name`.
			const template = consume_comptime_name(status);
			if (template !== undefined) {
				comptime_name = template;
				name = "";
			} else {
				name = consume(status);
			}
		}
	}
	// Map #op_* to internal function names
	const op_internal: Record<string, string> = {
		"#op_add": "add",
		"#op_sub": "sub",
		"#op_mul": "mul",
		"#op_div": "div",
		"#op_mod": "mod",
		"#op_as": "as",
		"#op_eq": "eq",
		"#op_ne": "ne",
		"#op_cmp": "cmp",
	};
	if (op_internal[name]) {
		name = op_internal[name];
	} else if (name.startsWith("#op_")) {
		add_error(
			status,
			"unknown_operator_function",
			`'${name}' isn't an operator the compiler knows — the operators are ${Object.keys(op_internal).join(", ")}`,
			name_start,
		);
	}
	const parent_for_type = status.stack.at(-1);
	let return_type = new Type("");
	if (
		name === "#init" &&
		(parent_for_type?.node_type === "struct" || parent_for_type?.node_type === "extend")
	) {
		return_type = new Type((parent_for_type as StructNode).name);
	}
	const func = new FunctionNode(start, visibility, name, return_type);
	func.comptime_name = comptime_name;
	func.attrs = take_attributes(status);
	if (is_inline) func.is_inline = true;
	if (is_final) func.is_final = true;
	if (is_unsafe) {
		func.is_unsafe = true;
		// Lockdown: `unsafe` is reserved for the System library. The boundary
		// is the end of the user's own source; source offsets past it belong
		// to the appended library source.
		if (status.unsafe_boundary === undefined || start < status.unsafe_boundary) {
			add_error(
				status,
				"unsafe_reserved",
				`'unsafe' is reserved for the System library — raw pointer manipulation is not available to user code`,
				start,
			);
		}
	}
	if (is_foreign) {
		func.is_foreign = true;
		// Free externs emit under a prefixed label so the marshalling adapter
		// can never collide with the C symbol it wraps (e.g. `atoi`). Method
		// externs keep the `struct_method` label, which can't collide either.
		const foreign_parent = status.stack.at(-1);
		if (foreign_parent?.node_type === "root" || foreign_parent?.node_type === "func") {
			func.label_name = `foreign_${name}`;
		}
	}

	if (accept("<", status)) {
		func.type_params.push(consume_name(status));
		while (accept(",", status)) {
			func.type_params.push(consume_name(status));
		}
		expect_close_angle(status);
	}

	if (expect("=", status) && expect("(", status)) {
		const parent = status.stack.at(-1)!;

		if (peek_current(status) !== ")") {
			parse_function_parameter(parent, func, status);
		}

		// `#destroy` and `#init` are instance lifecycle methods — they must
		// declare their receiver, like any other instance method. A method
		// with no `self` parameter is static, and a lifecycle hook that never
		// received its instance is meaningless. On a missing receiver the
		// error fires and a read-only `self` is injected so the body still
		// checks (references resolve; writes then ask for `ref self`).
		if (
			(name === "#destroy" || name === "#init") &&
			parent.node_type === "struct" &&
			!func.params.some((p) => p.is_self_param)
		) {
			add_error(
				status,
				"receiver_not_declared",
				`'${name}' must declare its receiver — spell it 'func ${name} = (self)' ('ref self' when it writes fields)`,
				start,
			);
			const self_param = new ParameterNode(start, "self", new Type((parent as StructNode).name));
			self_param.is_self_param = true;
			func.params.unshift(self_param);
		}

		// Validate: variadic params must be last
		for (let i = 0; i < func.params.length; i++) {
			if (func.params[i].is_variadic && i < func.params.length - 1) {
				add_error(
					status,
					"variadic_parameter_last",
					`Variadic parameter must be the last parameter`,
					func.params[i].start,
				);
			}
		}

		// A finisher ends a value: it needs one to end (`final func f = (self)`).
		if (
			func.is_final &&
			!func.consumes_self &&
			(parent.node_type === "struct" || parent.node_type === "extend") &&
			!func.params.some((p) => p.is_self_param)
		) {
			add_error(
				status,
				"final_needs_self",
				`a 'final' func ends the value it's called on — declare its receiver: 'final func ${name} = (self)'`,
				start,
			);
		}
		if (
			func.is_final &&
			parent.node_type !== "struct" &&
			parent.node_type !== "extend" &&
			!func.params.some((p) => p.name === "self")
		) {
			add_error(
				status,
				"final_needs_struct_method",
				`'final' is only allowed on a struct's methods`,
				start,
			);
		}

		func.is_static = !func.params[0]?.is_self_param;

		if (status.i < status.tokens.length) func.params_end = get_index(status);
		if (expect(")", status)) {
			if (is_foreign) {
				// `foreign func` — declaration only, no body. The backends emit
				// a marshalling adapter that calls the C symbol.
				func.is_foreign = true;
			} else if (accept("=>", status)) {
				if (peek_current(status) === "{") {
					// `=>` introduces an implicit-return expression only; a
					// block body must drop the arrow (`func f = (…) { … }`).
					add_error(
						status,
						"arrow_needs_expression",
						`'=>' must be followed by an expression; remove '=>' for a block body`,
						get_index(status),
					);
					// Recover by parsing the block as the body so the token
					// stream stays in sync for later errors.
					accept("{", status);
					func.has_body = true;
					status.stack.push(func);
					parse_statement(status);
					expect("}", status);
					status.stack.pop();
				} else {
					func.has_body = true;
					func.has_return = true;
					func.is_arrow_body = true;
					const return_expr = parse_expression(status);
					func.statements.push(new ReturnNode(return_expr.start, return_expr));
				}
			} else {
				const has_body = parent.node_type === "trait" ? accept("{", status) : expect("{", status);
				if (has_body) {
					func.has_body = true;

					status.stack.push(func);
					parse_statement(status);
					expect("}", status);
					status.stack.pop();

					// Constructors, destructors and the Handle construction
					// marker return through their own machinery, not a Nomen
					// `return`.
					if (name !== "#init" && name !== "#destroy" && name !== "#handle") {
						check_missing_return(func, status);
					}
				}
			}

			switch (parent.node_type) {
				case "root":
				case "func":
				case "block":
				case "pragma_if": {
					// `pragma_if` is the parse-time arm collector of a `#if` —
					// declarations inside a compile-time arm attach to the
					// pragma and move into the selected arm's block when it
					// closes. A plain block (a `#for` arm at type scope, or a
					// bare `{ }` scope) collects the function into its
					// statements the same way.
					(parent as BlockNode).statements.push(func);
					break;
				}
				case "struct":
				case "trait":
				case "extend":
				case "enum": {
					(parent as StructNode).functions.push(func);
					break;
				}
				default: {
					add_error(status, "function_cannot_appear", "Function cannot appear here", func.start);
				}
			}
		}
	}
}

function parse_function_parameter(parent: BaseNode, func: FunctionNode, status: ParseStatus) {
	const param_start = get_index(status);

	// `mv out TYPE` — an ownership-transferring (owned) return. Distinguished
	// from a `mv TYPE name` parameter by the `out` that follows `mv`.
	const returns_move = peek_current(status) === "mv" && peek_next(status) === "out";
	if (returns_move) {
		accept("mv", status);
	}
	// `ref out TYPE` — a BORROWED return: a view into storage the function's
	// `self` (or a `ref` parameter) owns. The caller neither frees it nor
	// may keep it past that owner. A plain `out TYPE` is always owned.
	const returns_borrow = peek_current(status) === "ref" && peek_next(status) === "out";
	if (returns_borrow) {
		accept("ref", status);
	}

	const out_start = peek_current(status) === "out" ? get_index(status) : undefined;
	if (accept("out", status)) {
		func.out_start = out_start;
		func.return_slot_start = param_start;
		// `out: self.length += 1` — an effect-only contract on a function
		// that returns nothing (no return type between `out` and `:`).
		if (!returns_move && !returns_borrow && accept(":", status)) {
			parse_out_contract(func, status, true);
			func.out_end = previous_token_end(status);
			func.out_has_contract = true;
			if (accept(",", status) && peek_current(status) !== ")") {
				parse_function_parameter(parent, func, status);
			}
			return;
		}
		func.return_type_start = get_index(status);
		// A func-typed return (`out func (out int)`): a closure factory's
		// return slot. The signature rides on the return Type
		// (Type.func_params / Type.func_return_type).
		if (at_func_type(status)) {
			consume(status);
			func.return_type = parse_func_type(status);
		} else if (peek_current(status) === "!") {
			// ERRORS_PLAN: the UNIT result form — `out ! E` (also `out !
			// E1, E2` / `out ! [.case]`): a function that returns nothing but
			// may fail. Desugars to the core `UnitResult<E>`; the same
			// error-set stamping and lifting as `T ! E` apply.
			const bang_start = get_index(status);
			consume(status); // the `!`
			func.return_type = make_result_type(
				undefined,
				parse_error_set(status, bang_start),
				bang_start,
			);
		} else {
			func.return_type = parse_type(status);
			reject_void_type(func.return_type, status, func.return_type_start);
		}
		// ERRORS_PLAN: the `!` form (`out string ! FetchError`, the composed
		// `out string ! E1, E2`, or the unit `out ! E`) — strip the parse
		// marker, record it on the function, and stamp the error set: the raw
		// member types for a composed set, or the error enum itself
		// (including an anonymous error set, `out T ! [.notfound]`).
		if (func.return_type.is_result_form) {
			func.returns_result = true;
			const unit = func.return_type.name === "UnitResult";
			if (unit) func.unit_result = true;
			const err_slot = func.return_type.type_args?.[unit ? 0 : 1];
			if (
				err_slot?.name === "anon_enum" &&
				err_slot.enum_cases?.length &&
				err_slot.is_composed_error_set
			) {
				func.result_error_types = err_slot.enum_cases.map((c) => c.types[0]);
			} else if (err_slot) {
				func.result_error_types = [err_slot];
			}
			func.return_type.is_result_form = undefined;
		}
		func.returns_move = returns_move;
		if (returns_borrow) func.returns_borrow = true;
		if (func.is_foreign && func.return_type.name === "string" && !returns_move) {
			// A plain `out string` foreign result is the symbol's own memory
			// (getenv): the adapter copies it, so the caller owns the copy.
			func.foreign_copies_return = true;
			func.returns_move = true;
		}

		// Optional return contract: `out TYPE: out >= 0 && out < cap`
		// The placeholder `out` refers to the return value.
		func.out_end = previous_token_end(status);
		if (accept(":", status)) {
			parse_out_contract(func, status);
			func.out_end = previous_token_end(status);
			func.out_has_contract = true;
		}

		if (accept(",", status) && peek_current(status) !== ")") {
			parse_function_parameter(parent, func, status);
		}
		return;
	}

	const param = new ParameterNode(param_start, "");
	func.params.push(param);

	// A member pragma's arms sit on the PRAGMA on the stack (it is the
	// parse-time collector), and a `#for` arm nests its members under an
	// arm block — the enclosing struct/trait that a `self` parameter binds
	// to is the nearest type entry below those parse-scope holders.
	let self_owner: StructNode | undefined;
	for (let i = status.stack.length - 1; i >= 0; i--) {
		const entry = status.stack[i];
		if (entry.node_type === "pragma_if" || entry.node_type === "block") continue;
		if (
			entry.node_type === "struct" ||
			entry.node_type === "trait" ||
			entry.node_type === "extend" ||
			entry.node_type === "enum"
		) {
			self_owner = entry as StructNode;
		}
		break;
	}

	const keyword = peek_current(status);
	if (accept("var", status)) {
		param.declaration = "var";
	} else if (accept("mv", status)) {
		param.declaration = "var";
		param.is_moved = true;
	}

	if (status.tokens[status.i]?.value === "ref" && status.tokens[status.i + 1]?.value === "self") {
		param.declaration = "var";
		param.is_ref = true;
		status.i += 2;
		param.name = "self";

		// Declared field set (FIELD_EFFECTS.md): `ref self { data }`.
		if (peek_current(status) === "{") {
			parse_field_set(param, status);
		}

		// ref self with constraint: ref self: constraint
		if (accept(":", status)) {
			param.constraint = parse_constraint(status);
		}

		param.type_start = param.start;
		param.type = new Type(self_owner?.name ?? "");
		param.is_self_param = true;
		if (func.is_final) {
			add_error(
				status,
				"final_takes_ref_self",
				`a 'final' func ends the value, so it takes 'self', not 'ref self'`,
				param.start,
			);
		}

		if (accept(",", status) && peek_current(status) !== ")") {
			parse_function_parameter(parent, func, status);
		}

		return;
	} else if (status.tokens[status.i]?.value === "self" && self_owner) {
		// `var self` / `cp self` / `mv self` are rejected: use `ref self`
		// for mutation (visible to the caller) or bare `self` (read-only).
		// A declaration keyword consumed above (var/cp/mv all set
		// declaration="var") is detectable here because a bare `self` is
		// still "const" at this point — this can't be done later in the
		// check pass.
		// `mv self` is a consuming method: lowered to a static whose first
		// parameter is an ordinary `mv` parameter of the owner type (see
		// FunctionNode.consumes_self).
		const owner_is_struct = self_owner.node_type === "struct" || self_owner.node_type === "extend";
		const consumes_self = (param.is_moved || !!func.is_final) && owner_is_struct;
		if ((param.is_moved || func.is_final) && !owner_is_struct) {
			if (func.is_final) {
				add_error(
					status,
					"final_needs_struct_method",
					`'final' is only allowed on a struct's methods`,
					param.start,
				);
			} else {
				add_error(
					status,
					"mv_self_needs_struct_method",
					`'mv self' is only allowed on a struct's methods`,
					param.start,
				);
			}
		} else if (param.declaration === "var" && !consumes_self) {
			add_error(
				status,
				"var_self_not_allowed",
				`'${keyword} self' is not allowed — use 'ref self' to mutate, 'mv self' to consume, or bare 'self' for read-only access`,
				param.start,
			);
		}
		// self with optional constraint: self: constraint
		status.i += 1;
		param.name = "self";
		if (consumes_self) {
			// `final func f = (self)` implies the move (`mv self` is accepted too).
			param.is_moved = true;
			param.declaration = "var";
			func.consumes_self = true;
			param.type_start = param.start;
			param.type = new Type(self_owner.name);
			if (self_owner.type_params?.length) {
				param.type.type_args = self_owner.type_params.map((t) => new Type(t));
			}
			if (accept(",", status) && peek_current(status) !== ")") {
				parse_function_parameter(parent, func, status);
			}
			return;
		}

		// `self { … }` — a field set refines a MUTABLE borrow; bare `self` is
		// a read-only receiver with nothing to declare.
		if (peek_current(status) === "{") {
			add_error(
				status,
				"field_set_needs_ref_parameter",
				`a field set is only allowed on a 'ref' parameter — bare 'self' is a read-only receiver`,
				get_index(status),
			);
			parse_field_set_raw(status);
		}

		if (accept(":", status)) {
			param.constraint = parse_constraint(status);
		}

		param.type_start = param.start;
		param.type = new Type(self_owner?.name ?? "");
		param.is_self_param = true;

		if (accept(",", status) && peek_current(status) !== ")") {
			parse_function_parameter(parent, func, status);
		}

		return;
	} else {
		// COMPTIME.md stage 4 (R4): a comptime type parameter — spelled
		// `type T` (canonical, the ordinary `Type name` order) or `T: type`
		// (the plan's spelling). The parameter NAMES a type instead of
		// holding a runtime value: the call site passes the type as a bare
		// name, the body uses it wherever a type (or a `META.info(T)`
		// argument) goes, and the specialization erases it from the
		// signature. Registering the name in `type_params` routes the
		// function through the existing generic-function machinery —
		// deferred body, substitution plumbing on the clone — unchanged.
		const at_type_param =
			status.tokens[status.i]?.value === "type" &&
			IDENTIFIER.test(status.tokens[status.i + 1]?.value ?? "");
		const at_type_param_colon =
			IDENTIFIER.test(status.tokens[status.i]?.value ?? "") &&
			status.tokens[status.i + 1]?.value === ":" &&
			status.tokens[status.i + 2]?.value === "type";
		if (at_type_param || at_type_param_colon) {
			if (param.declaration !== "const") {
				add_error(
					status,
					"type_parameter_takes_no_declaration",
					`a 'type' parameter takes no declaration keyword — it names a type, not a runtime value`,
					param.start,
				);
			}
			if (
				parent.node_type === "struct" ||
				parent.node_type === "trait" ||
				parent.node_type === "extend"
			) {
				add_error(
					status,
					"type_parameters_not_allowed",
					`'type' parameters are not allowed on methods — declare the function at file scope`,
					param.start,
				);
			}
			if (at_type_param_colon) {
				// The reversed `T: type` spelling is retired — `type T` (the
				// ordinary `Type name` order) is the one spelling. Recover by
				// binding the same type parameter so nothing cascades.
				add_error(
					status,
					"type_colon_retired",
					`'T: type' has retired — declare it 'type T' (the ordinary 'Type name' order)`,
					param.start,
				);
				param.type_start = get_index(status);
				param.name_start = get_index(status);
				param.name = consume_name(status);
				accept(":", status);
				consume(status);
			} else {
				param.type_start = get_index(status);
				consume(status);
				param.name_start = get_index(status);
				param.name = consume_name(status);
			}
			param.type = new Type("type");
			param.is_comptime_type = true;
			if (!func.type_params.includes(param.name)) {
				func.type_params.push(param.name);
			}
			if (accept(":", status)) {
				add_error(
					status,
					"type_parameter_takes_no_constraint",
					`a 'type' parameter takes no constraint — gate on the bound type with the comptime META predicates instead`,
					get_index(status),
				);
				param.constraint = parse_constraint(status);
			}
			if (accept("=", status)) {
				add_error(
					status,
					"type_parameter_takes_no_default",
					`a 'type' parameter takes no default value`,
					get_index(status),
				);
				param.default_value_start = get_index(status);
				param.default_value = parse_expression(status);
			}
			if (accept(",", status) && peek_current(status) !== ")") {
				parse_function_parameter(parent, func, status);
			}
			return;
		}
		if (accept("...", status)) {
			param.is_variadic = true;
		}

		const saved_i = status.i;
		const saved_errors_length = status.errors.length;
		param.type_start = get_index(status);
		if (at_func_type(status)) {
			// A func-typed parameter (`func (int, out int) f`): the `func`
			// marker word is consumed here and the recursive signature —
			// itself nesting-capable — lands on the ParameterNode. `func?`
			// marks the parameter nullable (it may hold `null`).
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
			// A func-typed parameter keeps the func-param shape (signature
			// on the ParameterNode).
			adopt_func_param_type(param, param.type);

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
	}

	// Only a method's `ref self` declares a field set (FIELD_EFFECTS.md): any
	// other function may replace anything in what it is passed. (The braces are
	// still consumed so later errors stay in sync.)
	if (peek_current(status) === "{") {
		const set_start = get_index(status);
		const set_end = parse_field_set_raw(status);
		const name_end = (param.name_start ?? param.start) + param.name.length;
		add_error(
			status,
			"field_set_needs_self",
			`only a method's 'ref self' can declare a field set — remove it from '${param.name}' ('nomen format' does this), or make the function a method`,
			set_start,
			param.name_start === undefined || set_end === undefined
				? undefined
				: {
						title: "Remove the field set",
						replace_start: name_end,
						replace_end: set_end,
						replace_text: "",
					},
		);
	}

	// Parse parameter constraint: int x: x > 5
	if (accept(":", status)) {
		param.constraint = parse_constraint(status);
	}

	if (accept("=", status)) {
		param.default_value_start = get_index(status);
		param.default_value = parse_expression(status);
	}

	if (!param.type.name && !param.default_value) {
		add_error(status, "expected_type_default", `Expected type or default value`, param.start);
	}

	if (accept(",", status) && peek_current(status) !== ")") {
		parse_function_parameter(parent, func, status);
	}
}

/**
 * The declared field set of a `ref self` receiver (FIELD_EFFECTS.md):
 * `{ name, cache }`, `{}` (none — scalar writes only), or absent entirely
 * (wildcard — the method may displace anything). The set is stored on the
 * ParameterNode with the source offsets the editor quick fix needs to extend
 * it in place. The caller has verified the current token is `{`.
 */
function parse_field_set(param: ParameterNode, status: ParseStatus) {
	if (!accept("{", status)) return;
	param.field_set = [];
	const fields: string[] = [];
	const span_start = get_index(status);
	let span_end = span_start;
	if (!accept("}", status)) {
		for (;;) {
			const field_start = get_index(status);
			const field = consume_name(status);
			span_end = field_start + field.length;
			if (fields.includes(field)) {
				add_error(
					status,
					"duplicate_field_set_field",
					`Duplicate field '${field}' in the field set`,
					field_start,
				);
			} else {
				fields.push(field);
			}
			if (!accept(",", status)) break;
			if (peek_current(status) === "}") break;
		}
		expect("}", status);
		param.field_set_span = { start: span_start, end: span_end };
	} else {
		// Empty braces: an empty span at the brace itself — the quick fix
		// inserts the fields inside the braces.
		param.field_set_span = { start: span_start, end: span_start };
	}
	param.field_set = fields;
}

/**
 * Error-recovery companion of `parse_field_set`: skip a brace set's tokens
 * without recording anything, after a set has already been rejected, so the
 * parameter list keeps parsing. Returns the offset just past the `}`.
 */
function parse_field_set_raw(status: ParseStatus): number | undefined {
	if (!accept("{", status)) return undefined;
	while (status.i < status.tokens.length && peek_current(status) !== "}") {
		status.i += 1;
	}
	const end = get_index(status) + 1;
	return accept("}", status) ? end : undefined;
}

/**
 * An `out` contract: `&&`-joined terms, each either a CONDITION on the
 * result (`out < self.length`) or a length EFFECT (`self.length += 1`,
 * `self.length -= 1`, `self.length = n`). Assignment-shaped terms become
 * FunctionNode.length_effects; the rest stay the return constraint.
 */
function parse_out_contract(func: FunctionNode, status: ParseStatus, effects_only = false) {
	const start = get_index(status);
	const terms: BaseNode[] = [];
	split_contract_terms(parse_expression(status), terms);
	const conditions: BaseNode[] = [];
	for (const term of terms) {
		if (term.node_type !== "assign") {
			const condition = usable_constraint(term, status);
			if (condition) conditions.push(condition);
			continue;
		}
		const effect = term as AssignmentNode;
		if (
			(effect.operator !== undefined && effect.operator !== "+=" && effect.operator !== "-=") ||
			effect.left_value.node_type !== "access"
		) {
			add_error(
				status,
				"invalid_out_effect",
				`An 'out' effect must change a field: 'x.f += k', 'x.f -= k' or 'x.f = e'`,
				effect.start,
			);
			continue;
		}
		(func.length_effects ??= []).push(effect);
	}
	if (conditions.length > 0 && effects_only) {
		add_error(
			status,
			"out_contract_without_return",
			`An 'out' contract without a return type can only declare effects`,
			start,
		);
		return;
	}
	if (conditions.length > 0) {
		func.return_constraint = conditions.reduce(
			(acc, c) => new OperationNode(acc.start, "&&", acc, c),
		);
	}
}

/**
 * Flatten top-level `&&` into terms. An effect's right side swallows the
 * terms after it (`self.length += 1 && out > 0` parses as `+= (1 && …)`),
 * so the leftmost operand of such a right side is the amount and the rest
 * are further terms.
 */
function split_contract_terms(node: BaseNode, terms: BaseNode[]) {
	if (node.node_type === "op" && (node as OperationNode).op === "&&") {
		split_contract_terms((node as OperationNode).left_value, terms);
		split_contract_terms((node as OperationNode).right_value, terms);
		return;
	}
	if (node.node_type === "assign") {
		const assign = node as AssignmentNode;
		const rhs = assign.right_value;
		if (rhs.node_type === "op" && (rhs as OperationNode).op === "&&") {
			const rest: BaseNode[] = [];
			split_contract_terms(rhs, rest);
			assign.right_value = rest.shift()!;
			terms.push(assign);
			terms.push(...rest);
			return;
		}
	}
	terms.push(node);
}

/** The source offset just past the last consumed token. */
function previous_token_end(status: ParseStatus): number | undefined {
	const t = status.tokens[status.i - 1];
	return t ? t.i + t.value.length : undefined;
}
