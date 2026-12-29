import add_error from "../add_error.ts";
import AccessNode from "../nodes/AccessNode.ts";
import AnonStructNode from "../nodes/AnonStructNode.ts";
import ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import AssignmentNode from "../nodes/AssignmentNode.ts";
import AsyncBlockNode from "../nodes/AsyncBlockNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import BitsetNode from "../nodes/BitsetNode.ts";
import BreakNode from "../nodes/BreakNode.ts";
import CastNode from "../nodes/CastNode.ts";
import { is_block_node } from "../nodes/check_node_type.ts";
import ContinueNode from "../nodes/ContinueNode.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import EnumNode from "../nodes/EnumNode.ts";
import ForLoopNode from "../nodes/ForLoopNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import GroupedNode from "../nodes/GroupedNode.ts";
import IfElseNode from "../nodes/IfElseNode.ts";
import IndexNode from "../nodes/IndexNode.ts";
import LetNode from "../nodes/LetNode.ts";
import MatchNode from "../nodes/MatchNode.ts";
import NullAccessNode from "../nodes/NullAccessNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import RangeNode from "../nodes/RangeNode.ts";
import ReturnNode from "../nodes/ReturnNode.ts";
import RootNode from "../nodes/RootNode.ts";
import SpawnNode from "../nodes/SpawnNode.ts";
import StructNode from "../nodes/StructNode.ts";
import SwitchNode from "../nodes/SwitchNode.ts";
import TraitNode from "../nodes/TraitNode.ts";
import UnsafeBlockNode from "../nodes/UnsafeBlockNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import WhileLoopNode from "../nodes/WhileLoopNode.ts";
import check_access_node from "./check_access_node.ts";
import check_anon_struct from "./check_anon_struct.ts";
import check_array_values_node from "./check_array_values_node.ts";
import check_assignment_node from "./check_assignment_node.ts";
import check_async_block_node from "./check_async_block_node.ts";
import check_bitset_node from "./check_bitset_node.ts";
import check_block_node from "./check_block_node.ts";
import check_break_or_continue_node from "./check_break_or_continue_node.ts";
import check_cast_node from "./check_cast_node.ts";
import check_declaration_node from "./check_declaration_node.ts";
import check_enum_node from "./check_enum_node.ts";
import check_for_loop_node from "./check_for_loop_node.ts";
import check_function_call_node, { check_function_bounds } from "./check_function_call_node.ts";
import check_function_node from "./check_function_node.ts";
import check_if_else_node from "./check_if_else_node.ts";
import check_index_node from "./check_index_node.ts";
import check_let_node from "./check_let_node.ts";
import check_match_node from "./check_match_node.ts";
import check_null_access_node from "./check_null_access_node.ts";
import check_operation_node from "./check_operation_node.ts";
import check_pragma_for_node from "./check_pragma_for_node.ts";
import check_range_node from "./check_range_node.ts";
import check_return_node from "./check_return_node.ts";
import check_spawn_node from "./check_spawn_node.ts";
import check_struct_node from "./check_struct_node.ts";
import check_switch_node from "./check_switch_node.ts";
import check_trait_node from "./check_trait_node.ts";
import check_unsafe_block_node from "./check_unsafe_block_node.ts";
import check_value_node from "./check_value_node.ts";
import check_while_loop_node from "./check_while_loop_node.ts";
import check_with_block from "./check_with_block.ts";
import type CheckStatus from "./CheckStatus.ts";
import { mark_holds_async_scoped } from "./utils/async_scoped_escape.ts";
import { evaluate_comptime, rewrite_meta_name_chains } from "./utils/comptime.ts";
import { forget_globals_after_destroy } from "./utils/global_facts.ts";
import { forget_moves_from } from "./utils/moved_variables.ts";
import name_branch_string from "./utils/name_branch_string.ts";

export default function check_node(node: BaseNode, status: CheckStatus): boolean {
	let result = true;

	switch (node.node_type) {
		case "root": {
			check_block_node(node as RootNode, status);
			break;
		}
		case "struct": {
			// Type-level checks carry the declaring type as the accessor
			// scope: field types, defaults and method signatures resolve
			// their namespace through it (docs/SCOPING.md) — the checker's
			// stack carries only roots during these checks.
			const prev_scope = status.current_scope_decl;
			status.current_scope_decl = node;
			try {
				check_struct_node(node as StructNode, status);
			} finally {
				status.current_scope_decl = prev_scope;
			}
			break;
		}
		case "extend": {
			// An `extend struct/class Name { ... }` only adds methods. They
			// were merged into the target struct's `functions` array during
			// the gather pass (apply_extensions), so check_struct_node checks
			// them; nothing to do here.
			break;
		}
		case "trait": {
			const prev_scope = status.current_scope_decl;
			status.current_scope_decl = node;
			try {
				check_trait_node(node as TraitNode, status);
			} finally {
				status.current_scope_decl = prev_scope;
			}
			break;
		}
		case "enum": {
			const prev_scope = status.current_scope_decl;
			status.current_scope_decl = node;
			try {
				check_enum_node(node as EnumNode, status);
			} finally {
				status.current_scope_decl = prev_scope;
			}
			break;
		}
		case "bitset": {
			const prev_scope = status.current_scope_decl;
			status.current_scope_decl = node;
			try {
				check_bitset_node(node as BitsetNode, status);
			} finally {
				status.current_scope_decl = prev_scope;
			}
			break;
		}
		case "func": {
			check_function_node(node as FunctionNode, status);
			check_function_bounds(node as FunctionNode, status);
			break;
		}
		case "declare": {
			check_declaration_node(node as DeclarationNode, status);
			mark_holds_async_scoped(
				(node as DeclarationNode).name,
				(node as DeclarationNode).value,
				status,
			);
			break;
		}
		case "assign": {
			check_assignment_node(node as AssignmentNode, status);
			forget_globals_after_destroy(status);
			break;
		}
		case "func_call": {
			result = check_function_call_node(node as FunctionCallNode, status);
			break;
		}
		case "access": {
			result = check_access_node(node as AccessNode, status);
			// `"\{a && f(g())}"`: an operator the check lowered to an `if` is
			// still one operand, which the backends join in parentheses.
			const access = node as AccessNode;
			if (access.target?.node_type === "if" && (access.target as IfElseNode).short_circuit) {
				access.target = new GroupedNode(access.target.start, access.target);
			}
			break;
		}
		case "if": {
			check_if_else_node(node as IfElseNode, status);
			break;
		}
		case "cast": {
			check_cast_node(node as CastNode, status);
			break;
		}
		case "match": {
			check_match_node(node as MatchNode, status);
			break;
		}
		case "switch": {
			check_switch_node(node as SwitchNode, status);
			break;
		}
		case "for": {
			check_for_loop_node(node as ForLoopNode, status);
			break;
		}
		case "while": {
			check_while_loop_node(node as WhileLoopNode, status);
			break;
		}
		case "grouped": {
			result = check_node((node as GroupedNode).value, status);
			if (result) name_branch_string(node as GroupedNode, status);
			break;
		}
		case "op": {
			result = check_operation_node(node as OperationNode, status);
			// `a || b && f(g())`: likewise, an operand the check lowered to an
			// `if` is still one operand (the node itself may now be that `if`).
			if (node.node_type === "op") {
				const op = node as OperationNode;
				for (const side of ["left_value", "right_value"] as const) {
					const operand = op[side];
					if (operand?.node_type === "if" && (operand as IfElseNode).short_circuit) {
						op[side] = new GroupedNode(operand.start, operand);
					}
				}
			}
			break;
		}
		case "array": {
			result = check_array_values_node(node as ArrayValuesNode, status);
			break;
		}
		case "range": {
			result = check_range_node(node as RangeNode, status);
			break;
		}
		case "value": {
			result = check_value_node(node as ValueNode, status);
			break;
		}
		case "break": {
			check_break_or_continue_node(node as BreakNode, status);
			break;
		}
		case "continue": {
			check_break_or_continue_node(node as ContinueNode, status);
			break;
		}
		case "panic":
		case "todo": {
			// todo
			break;
		}
		case "return": {
			check_return_node(node as ReturnNode, status);
			break;
		}
		case "let": {
			check_let_node(node as LetNode, status);
			break;
		}
		case "raw": {
			// Anything can go in here
			break;
		}
		case "spawn": {
			result = check_spawn_node(node as SpawnNode, status);
			break;
		}
		case "async_block": {
			check_async_block_node(node as AsyncBlockNode, status);
			break;
		}
		case "anon_struct": {
			result = check_anon_struct(node as AnonStructNode, status);
			break;
		}
		case "index": {
			result = check_index_node(node as IndexNode, status);
			break;
		}
		case "null_access": {
			result = check_null_access_node(node as NullAccessNode, status);
			break;
		}
		case "unsafe": {
			result = check_unsafe_block_node(node as UnsafeBlockNode, status);
			break;
		}
		case "block": {
			// A bare nested block statement: a plain lexical scope. The
			// statement walk (and the checker scope stack push/pop) is exactly
			// what if/loop bodies go through. The block's declarations are
			// popped at the closing brace — unlike a branch (whose clones
			// isolate it), a block is sequential, so its entries join the
			// shared `values` table and are truncated here.
			const values_len = status.values.length;
			const with_info = (node as { with_info?: import("../parse/parse_with.ts").WithInfo })
				.with_info;
			if (with_info) {
				check_with_block(node as import("../nodes/NestedBlockNode.ts").default, with_info, status);
				(status.with_targets ??= []).push(with_info.target_text);
			}
			check_block_node(node as import("../nodes/NestedBlockNode.ts").default, status);
			if (with_info) status.with_targets?.pop();
			status.values.length = values_len;
			forget_moves_from(values_len, status);
			break;
		}
		case "pragma_for": {
			// Compile-time `#for` (stage 2): expanded into per-field blocks
			// spliced after the node; the enclosing walk checks them as
			// ordinary blocks. Deferred (generic-T) loops return untouched.
			check_pragma_for_node(node as import("../nodes/PragmaForNode.ts").default, status);
			break;
		}
		case "pragma_error": {
			// User compile-error directive (`#error "message"`): a live one
			// always fails the compile. Dead `#if` arms are folded away
			// before any checking, so a gated `#error` never reaches here.
			const pragma = node as import("../nodes/PragmaErrorNode.ts").default;
			let message = pragma.message;
			if (pragma.message_expr) {
				// An interpolated/composed message (`"missing \{field.name}"`)
				// folds through the comptime string evaluator — META chains
				// first (file scope has no per-block pass to fold them), then
				// the literal walk; a `#for` expansion already folded any
				// bindings into the expression before this ran.
				rewrite_meta_name_chains([pragma.message_expr], status);
				const folded = evaluate_comptime(pragma.message_expr);
				if (!folded || folded.kind !== "string") {
					add_error(
						status,
						"error_message_not_comptime",
						"'#error' message must fold to a comptime string",
						node.start,
					);
					break;
				}
				message = folded.value;
			}
			add_error(status, "user_error", message, node.start);
			break;
		}
		case "enum_case_decl": {
			// An enum-body pragma arm's `case` declaration that survived to
			// check: expansion consumes every one, so this means a `#for`
			// that never ran (an enum host outside a checked path).
			add_error(
				status,
				"enum_case_not_expanded",
				"enum case declarations expand at the enum's check — this one never did",
				node.start,
			);
			result = false;
			break;
		}
		default: {
			add_error(status, "unknown_node_type", `Unknown node type: ${node.node_type}`, node.start);
			result = false;
			break;
		}
	}

	promote_allocations(node, status);

	return result;
}

function promote_allocations(node: BaseNode, status: CheckStatus) {
	// If allocations have been hoisted out of e.g. function params in a child of
	// this node, and the parent of this node is a block node, add the allocations
	// to this node so that they will be declared in the block node, before they
	// are used in this node
	// E.g. something like
	// func print() {
	//   ...
	//   const z = "\{5}..."
	// }
	// will become
	// func print() {
	//   ...
	//   const _param_1 = 5.to_string()
	//   const z = _string_interpolate("%s...", _param_1)
	//   free(_param_1)
	// }
	if (status.allocations.length) {
		let parent = status.stack.at(-1);
		if (is_block_node(parent)) {
			node.allocations ??= [];
			node.allocations.push(...status.allocations);
			// HACK: We need allocations to be cleared in the status that this one may
			// have been cloned from, so we can't just set status.allocations = []
			status.allocations.length = 0;
		}
	}
}
