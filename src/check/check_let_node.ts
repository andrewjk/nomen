import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import type ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import { is_returning_node } from "../nodes/check_node_type.ts";
import LetNode from "../nodes/LetNode.ts";
import type ReturningNode from "../nodes/ReturningNode.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import check_type_and_value_match from "./utils/check_type_and_value_match.ts";
import { coercion_value } from "./utils/fold_int_constant.ts";
import { clone_type } from "./utils/tuple_struct.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";

export default function check_let_node(node: LetNode, status: CheckStatus) {
	let func: ReturningNode | null = null;
	for (let i = status.stack.length - 1; i >= 0; i--) {
		if (is_returning_node(status.stack[i])) {
			func = status.stack[i] as ReturningNode;
			break;
		}
	}

	// A match/switch arm yielding an array literal (`case .a -> [1, 2]`)
	// yields an owned heap copy: `[1, 2].copy()`. The arms may differ in
	// length and the value outlives the arm, so a stack literal can't be
	// the join's storage — both backends already build `.copy()` as a fresh
	// heap `T[]`. (Nested literals and an explicitly fixed-size join keep
	// their stack form.)
	if (
		(func?.node_type === "match" || func?.node_type === "switch") &&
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

	const old_expected_type = status.expected_type;
	if (func?.return_type?.name && func.return_type.name !== "?") {
		status.expected_type = func.return_type;
	}

	if (!check_node(node.value, status)) {
		status.expected_type = old_expected_type;
		return;
	}
	status.expected_type = old_expected_type;

	node.type = type_from_value_node(node.value, status);

	if (func) {
		if (func.return_type.name) {
			if (func.return_type.name !== "?") {
				const value_type = type_from_value_node(node.value, status);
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
			(func.node_type === "match" || func.node_type === "switch") &&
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
