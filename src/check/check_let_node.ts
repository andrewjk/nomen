import add_error from "../add_error.ts";
import { structs_named } from "../build_common/structs_named.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import type ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import type AsyncBlockNode from "../nodes/AsyncBlockNode.ts";
import { is_returning_node } from "../nodes/check_node_type.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import LetNode from "../nodes/LetNode.ts";
import type ReturningNode from "../nodes/ReturningNode.ts";
import type Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import check_type_and_value_match from "./utils/check_type_and_value_match.ts";
import copy_borrowed_coalesce from "./utils/copy_borrowed_coalesce.ts";
import { find_mono_enum } from "./utils/enum_mono.ts";
import { coercion_value } from "./utils/fold_int_constant.ts";
import is_whole_value from "./utils/is_whole_value.ts";
import { find_result_enum } from "./utils/result_display.ts";
import { take_yielded_variable } from "./utils/take_owned.ts";
import { clone_type } from "./utils/tuple_struct.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import { wrapped_type_arg } from "./utils/wrapped_args.ts";

export default function check_let_node(node: LetNode, status: CheckStatus) {
	const parent = status.stack.at(-1);
	if (parent?.node_type === "async_block" && !(parent as AsyncBlockNode).is_expression) {
		add_error(
			status,
			"let_yields_value",
			`'let' yields the value of an 'async' expression — this 'async' block is a statement; write 'const x = async { ... let v }'`,
			node.start,
		);
		return;
	}
	let func: ReturningNode | null = null;
	for (let i = status.stack.length - 1; i >= 0; i--) {
		if (is_returning_node(status.stack[i])) {
			func = status.stack[i] as ReturningNode;
			break;
		}
	}

	// A match/switch/if arm yielding an array literal (`case .a -> [1, 2]`)
	// yields an owned heap copy: `[1, 2].copy()`. The arms may differ in
	// length and the value outlives the arm, so a stack literal can't be
	// the join's storage — both backends already build `.copy()` as a fresh
	// heap `T[]`. (Nested literals and an explicitly fixed-size join keep
	// their stack form.)
	if (
		(func?.node_type === "match" || func?.node_type === "switch" || func?.node_type === "if") &&
		node.value.node_type === "array" &&
		!(node.value as ArrayValuesNode).values.some((v) => v.node_type === "array") &&
		!(func.return_type?.storage_kind === "stack_array" && func.return_type.length) &&
		// A tuple literal (`!! [0, .fail(e)]` joining a tuple) is a value
		// struct built in place, not an array: it has nothing to copy.
		!func.return_type?.name?.startsWith("_Tuple_") &&
		!func.return_type?.tuple_types?.length
	) {
		const literal = node.value;
		node.value = new AccessNode(
			literal.start,
			literal,
			new AccessFunctionCallNode(literal.start, "copy"),
		);
	}

	await_async_yield(node, status);
	if (!take_yielded_variable(node, status)) return;

	const old_expected_type = status.expected_type;
	// (An earlier `null` arm names no type to expect.)
	if (func?.return_type?.name && !["?", "null"].includes(func.return_type.name)) {
		status.expected_type = func.return_type;
	}

	// On the stack while its value is checked, so the value's temps go on the
	// `let`, as a `return`'s do. With the block on top, each operand would keep
	// its own, where keep_left_first can't see them.
	status.stack.push(node);
	let value_ok: boolean;
	try {
		value_ok = check_node(node.value, status);
	} finally {
		status.stack.pop();
	}
	if (!value_ok) {
		status.expected_type = old_expected_type;
		return;
	}
	node.value = copy_borrowed_coalesce(node.value, status);
	status.expected_type = old_expected_type;

	node.type = type_from_value_node(node.value, status);
	node.on_value?.(node.value, status);

	// `if c -> null else -> s`: the first arm's `null` said only that the
	// value is nullable; a later arm says what of.
	const is_value = !!node.type.name && node.type.name !== "null";
	if (func?.return_type.name === "null" && is_value) {
		func.return_type = as_nullable(node.type);
	}
	// The other way round, `if c -> s else -> null`: the earlier arms said
	// what of, and this one that it can be null.
	const joins =
		func?.node_type === "if" || func?.node_type === "switch" || func?.node_type === "match";
	// (Where a `T` is wanted, the `null` arm is the mistake.)
	// Read directly by a `??` or a null test, it isn't: `expected_type` is the
	// type wanted of the whole expression.
	const wanted =
		func && is_whole_value(func, status) ? success_type(old_expected_type, status) : undefined;
	const wants_value =
		!!wanted?.name && wanted.name !== "?" && !wanted.is_nullable && !wanted.is_nullable_array;
	if (func && joins && node.type.name === "null") {
		const t = func.return_type;
		if (wants_value) {
			const errors = status.errors.length;
			check_type_and_value_match(wanted, node.type, "null", status, node.value.start, "return");
			if (status.errors.length > errors) return;
		} else if (t.name && t.name !== "?" && t.name !== "null" && !t.is_view && !t.is_ref) {
			func.return_type = as_nullable(t);
		}
	}
	if (func) {
		if (func.return_type.name) {
			if (func.return_type.name !== "?") {
				const value_type = type_from_value_node(node.value, status);
				// A function that returns nothing has the type `void` once a bare
				// `return` in it has been checked, and until then no type.
				if (!value_type.name && func.return_type.name === "void") return;
				const value_str = coercion_value(node.value, status, func.return_type);
				const error_pos = node.value.node_type === "grouped" ? node.start + 2 : node.value.start;
				check_type_and_value_match(
					func.return_type,
					value_type,
					value_str,
					status,
					error_pos,
					"return",
				);
				func.return_type.is_static = value_type.is_static;
			}
		} else if (
			(func.node_type === "match" || func.node_type === "switch" || func.node_type === "if") &&
			node.type.storage_kind === "stack_array" &&
			!node.type.elem &&
			(node.value.node_type === "func_call" ||
				(node.value.node_type === "access" &&
					(node.value as AccessNode).access.node_type === "access_func"))
		) {
			// An arm yielding a call's `T[]` result (including a literal arm
			// rewritten to `[…].copy()` above): the value is an owned heap
			// buffer, so the match yields a heap `T[]`. Typed as a stack
			// array, the backends built the join as one (C rejected the arm
			// stores; aarch64 read an empty array).
			const heap = clone_type(node.type);
			heap.is_array_heap = true;
			heap.length = undefined;
			func.return_type = heap;
		} else {
			func.return_type = node.type;
		}
	}
}

/** The `T` a value lifts into where a `T ! E` is expected; else `type`. */
function success_type(type: Type | undefined, status: CheckStatus): Type | undefined {
	const ok = find_result_enum(type?.name, status)?.cases.find((c) => c.name === "ok");
	const payload = ok?.params[0]?.type;
	return payload ? (wrapped_type_arg(payload.name) ?? payload) : type;
}

/** `T` as `T?` (`Array<int>` as `Array<int>?`). */
function as_nullable(type: Type): Type {
	const nullable = clone_type(type);
	if (type.is_array) {
		nullable.is_nullable_array = true;
		// The arms' array literals are heap copies (above).
		if (type.storage_kind === "stack_array" && !type.elem) {
			nullable.is_array_heap = true;
			nullable.length = undefined;
		}
	} else {
		nullable.is_nullable = true;
	}
	return nullable;
}

/**
 * An `async` expression's `let` (parse_async_expression binds the value to
 * `_await_N` first): a task yields its result, waiting for it inside the
 * block, so the block's deadline fails it with Cancelled.
 */
function await_async_yield(node: LetNode, status: CheckStatus) {
	if (!node.async_yield || node.value.node_type !== "value") return;
	const name = String((node.value as ValueNode).value);
	if (!check_node(node.value, status)) return;
	const type = type_from_value_node(node.value, status);
	const struct = structs_named(status.structs, type?.name).at(0);
	if (!struct?.is_library || (struct.generic_name ?? struct.name) !== "Task") {
		// A plain value runs inline (the deadline can't interrupt it) and
		// lifts into the expression's `T ! Cancelled`; a result keeps its
		// own errors (generic code can't join Cancelled onto them).
		const result_enum = find_mono_enum(type.name, status);
		const is_result =
			result_enum?.template_name === "Result" || result_enum?.template_name === "UnitResult";
		if (is_result) return;
		const call = new FunctionCallNode(node.start, "async_value");
		call.params = [new ValueNode(node.start, name)];
		call.move_param_indices = [0];
		// Compiler glue: the helper is library-private.
		(call as { synthesized_access?: boolean }).synthesized_access = true;
		node.value = call;
		return;
	}
	node.value = new AccessNode(
		node.start,
		new ValueNode(node.start, name),
		new AccessFunctionCallNode(node.start, "result"),
	);
}
