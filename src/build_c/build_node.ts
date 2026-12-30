import { has_null_chain } from "../build_common/null_chain.ts";
import { is_nullable_flagged_type } from "../build_common/nullable_scalar.ts";
import { is_nullable_enum_with_data } from "../build_common/nullable_struct.ts";
import { structs_named } from "../build_common/structs_named.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import AnonStructNode from "../nodes/AnonStructNode.ts";
import ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import AssignmentNode from "../nodes/AssignmentNode.ts";
import AsyncBlockNode from "../nodes/AsyncBlockNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import BitsetNode from "../nodes/BitsetNode.ts";
import BreakNode from "../nodes/BreakNode.ts";
import CastNode from "../nodes/CastNode.ts";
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
import NestedBlockNode from "../nodes/NestedBlockNode.ts";
import NullAccessNode from "../nodes/NullAccessNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import PanicNode from "../nodes/PanicNode.ts";
import ParameterNode from "../nodes/ParameterNode.ts";
import RangeNode from "../nodes/RangeNode.ts";
import RawNode from "../nodes/RawNode.ts";
import ReturnNode from "../nodes/ReturnNode.ts";
import RootNode from "../nodes/RootNode.ts";
import StructNode from "../nodes/StructNode.ts";
import SwitchNode from "../nodes/SwitchNode.ts";
import TodoNode from "../nodes/TodoNode.ts";
import TraitNode from "../nodes/TraitNode.ts";
import UnsafeBlockNode from "../nodes/UnsafeBlockNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import WhileLoopNode from "../nodes/WhileLoopNode.ts";
import build_access_node from "./build_access_node.ts";
import build_array_values_node from "./build_array_values_node.ts";
import build_assignment_node from "./build_assignment_node.ts";
import build_async_block_node from "./build_async_block_node.ts";
import build_bitset_node from "./build_bitset_node.ts";
import build_break_node from "./build_break_node.ts";
import build_cast_node from "./build_cast_node.ts";
import build_continue_node from "./build_continue_node.ts";
import build_declaration_node from "./build_declaration_node.ts";
import build_enum_node from "./build_enum_node.ts";
import build_for_loop_node from "./build_for_loop_node.ts";
import build_function_call_node from "./build_function_call_node.ts";
import build_if_else_node from "./build_if_else_node.ts";
import build_index_node from "./build_index_node.ts";
import build_let_node from "./build_let_node.ts";
import build_magic_ctor_node from "./build_magic_ctor.ts";
import build_match_node from "./build_match_node.ts";
import build_nested_block_node from "./build_nested_block_node.ts";
import { build_null_chain_value_c } from "./build_null_chain_value.ts";
import build_operation_node from "./build_operation_node.ts";
import build_panic_node from "./build_panic_node.ts";
import build_parameter_node from "./build_parameter_node.ts";
import build_range_node from "./build_range_node.ts";
import build_raw_node from "./build_raw_node.ts";
import build_return_node from "./build_return_node.ts";
import build_root_node from "./build_root_node.ts";
import build_struct_node from "./build_struct_node.ts";
import build_switch_node from "./build_switch_node.ts";
import build_todo_node from "./build_todo_node.ts";
import build_trait_node from "./build_trait_node.ts";
import build_value_node from "./build_value_node.ts";
import build_while_loop_node from "./build_while_loop_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import build_lambda_value from "./utils/build_lambda_value.ts";
import build_short_circuit from "./utils/build_short_circuit.ts";
import { splice_decl_from_c_scopes } from "./utils/c_scope.ts";
import { discard_use_suffix, statement_ends_with_block } from "./utils/statement_tail.ts";

export default function build_node(node: BaseNode, status: BuildStatus, with_semicolon = false) {
	// Build any associated declarations first, e.g. for function call params that
	// will later be freed. Dedupe via `status.emitted_allocations` so an
	// allocation already surfaced per-statement by `emit_allocations` (or by an
	// earlier build of this shared AST — we must not clear-as-we-go) emits once.
	if (node.allocations) {
		if (!status.emitted_allocations) status.emitted_allocations = new Set();
		for (let decl of node.allocations) {
			if (status.emitted_allocations.has(decl)) continue;
			status.emitted_allocations.add(decl);
			build_node(decl, status, true);
		}
	}

	switch (node.node_type) {
		case "root": {
			build_root_node(node as RootNode, status);
			break;
		}
		case "declare": {
			const decl = node as DeclarationNode;
			build_declaration_node(decl, status);
			if (decl.value?.node_type === "func") {
				with_semicolon = false;
			}
			break;
		}
		case "assign": {
			build_assignment_node(node as AssignmentNode, status);
			break;
		}
		case "struct": {
			build_struct_node(node as StructNode, status);
			break;
		}
		case "extend": {
			// Methods on `extend struct/class Name { ... }` were merged into
			// the target struct's functions during check and are emitted by
			// build_struct_node; the extend node itself carries no code.
			break;
		}
		case "trait": {
			build_trait_node(node as TraitNode, status);
			break;
		}
		case "enum": {
			// Generic enums are templates — only their monomorphized forms
			// (created during check) have a concrete layout to emit.
			if (!(node as EnumNode).is_generic) {
				build_enum_node(node as EnumNode, status);
			}
			break;
		}
		case "bitset": {
			build_bitset_node(node as BitsetNode, status);
			break;
		}
		case "func": {
			// A lambda in VALUE position (a func-typed call argument, or a
			// declaration/assignment initializer): its definition is hoisted
			// to file scope (C may not nest function definitions in an
			// expression) and the value is the function's identifier. A named
			// `func` STATEMENT never reaches build_node — block builders call
			// build_function_node directly — so anything here is a lambda.
			build_lambda_value(node as FunctionNode, status);
			with_semicolon = false;
			break;
		}
		case "func_call": {
			// The `Spawnable` construction (the deferred-call special form —
			// Thread/Coroutine(fn(args)) or any other `Spawnable` conformer)
			// packs its task eagerly and yields the instance (docs/ASYNC.md,
			// "The construction special form") — it never resolves as a call.
			const fc = node as FunctionCallNode;
			if (fc.is_thread_ctor || fc.is_fiber_ctor || fc.is_awaitable_ctor || fc.is_weak_ctor) {
				build_magic_ctor_node(fc, status);
				break;
			}
			build_function_call_node(node as FunctionCallNode, status);
			break;
		}
		case "access": {
			const access = node as AccessNode;
			// A field read after a `?.` hop (`a?.b.c`) continues the chain: a
			// nullable value, lowered by the chain builder (a plain member
			// read would apply to the chain's statement-expression).
			if (access.access.node_type === "access_field" && has_null_chain(access.target)) {
				build_null_chain_value_c(access, status);
				break;
			}
			// A nursery.start(Thread(...)) or Thread(...).start() used as a
			// top-level statement discards its Task → fire-and-forget
			// (a spawn statement discards its Task).
			if (with_semicolon && access.access.node_type === "access_func") {
				const afn = access.access as AccessFunctionCallNode;
				if (afn.is_nursery_spawn) afn.is_statement = true;
			}
			build_access_node(access, status);
			break;
		}
		case "grouped": {
			const inner = (node as GroupedNode).value;
			status.code += "(";
			// Parentheses hold a value, so an `if`/`match`/`switch` in them is a
			// value flow wherever they sit (`1 + (switch { … })`, a call
			// argument): it joins into a temp of its own, never an enclosing
			// declaration's slot (return_assign) — C has no statement there.
			if (is_value_flow(inner)) {
				if (!status.in_condition || !build_short_circuit(inner, status)) {
					build_flow_value_expr(inner, status);
				}
			} else {
				build_node(inner, status);
			}
			status.code += ")";
			break;
		}
		case "cast": {
			build_cast_node(node as CastNode, status);
			break;
		}
		case "op": {
			build_operation_node(node as OperationNode, status);
			break;
		}
		case "if": {
			if (is_condition_value_flow(node, status)) {
				if (!build_short_circuit(node, status)) build_flow_value_expr(node, status);
				break;
			}
			build_if_else_node(node as IfElseNode, status);
			with_semicolon = false;
			break;
		}
		case "match": {
			if (is_condition_value_flow(node, status)) {
				build_flow_value_expr(node, status);
				break;
			}
			build_match_node(node as MatchNode, status);
			with_semicolon = false;
			break;
		}
		case "switch": {
			if (is_condition_value_flow(node, status)) {
				build_flow_value_expr(node, status);
				break;
			}
			build_switch_node(node as SwitchNode, status);
			with_semicolon = false;
			break;
		}
		case "for": {
			build_for_loop_node(node as ForLoopNode, status);
			with_semicolon = false;
			break;
		}
		case "while": {
			build_while_loop_node(node as WhileLoopNode, status);
			with_semicolon = false;
			break;
		}
		case "break": {
			build_break_node(node as BreakNode, status);
			break;
		}
		case "continue": {
			build_continue_node(node as ContinueNode, status);
			break;
		}
		case "panic": {
			build_panic_node(node as PanicNode, status);
			with_semicolon = false;
			break;
		}
		case "todo": {
			build_todo_node(node as TodoNode, status);
			with_semicolon = false;
			break;
		}
		case "return": {
			if ((node as ReturnNode).from_inline) {
				with_semicolon = false;
			} else {
				build_return_node(node as ReturnNode, status);
			}
			break;
		}
		case "let": {
			build_let_node(node as LetNode, status);
			break;
		}
		case "value": {
			build_value_node(node as ValueNode, status);
			break;
		}
		case "array": {
			build_array_values_node(node as ArrayValuesNode, status);
			break;
		}
		case "range": {
			build_range_node(node as RangeNode, status);
			break;
		}
		case "raw": {
			build_raw_node(node as RawNode, status);
			with_semicolon = false;
			break;
		}
		case "async_block": {
			build_async_block_node(node as AsyncBlockNode, status);
			with_semicolon = false;
			break;
		}
		case "block": {
			build_nested_block_node(node as NestedBlockNode, status);
			with_semicolon = false;
			break;
		}
		case "anon_struct": {
			const anon = node as AnonStructNode;
			// A base-bearing literal (`[ .. <base>, ... ]`) emits its base
			// expression — the destination slot gets a copy of the base (the
			// mv-struct copy/mv rule was enforced at check time); the
			// destination sites apply the field overrides afterwards.
			if (anon.base) {
				build_node(anon.base, status);
				release_moved_base(anon.base, status);
				break;
			}
			for (const field of anon.fields) {
				build_node(field.value, status);
			}
			break;
		}
		case "null_access": {
			// ERRORS_PLAN: a nullable chain lowers as a nullable VALUE — a
			// statement-expression that evaluates the chain once and yields
			// the member (in-band string null, or the companion `_has` flag
			// written through `current_nullable_call_flag` when a consumer
			// pre-allocated it). The `??` / `== null` consumers flatten the
			// chain themselves and never reach this dispatch.
			build_null_chain_value_c(node as NullAccessNode, status);
			break;
		}
		case "index": {
			build_index_node(node as IndexNode, status);
			break;
		}
		case "unsafe": {
			// `unsafe { ... }` is a pure checker-level scope: the statements
			// build sequentially. Statements that need their own semicolons
			// handle that themselves (mirrors the root/func block builders).
			for (const stmt of (node as UnsafeBlockNode).statements) {
				build_node(stmt, status, true);
			}
			with_semicolon = false;
			break;
		}
		default: {
			throw Error("Invalid node: " + node.node_type);
		}
	}

	// Add a semicolon if this is a statement
	if (with_semicolon) {
		// But not if the statement's emission ended with a block (a branch
		// lowered to a C if/switch statement — see statement_ends_with_block).
		// The historical `status.code.endsWith("}\n")` peek forced a FULL
		// flatten of the accumulated code rope (an O(code) copy) at
		// per-statement frequency, which made builds quadratic in memory.
		if (!statement_ends_with_block(node, status)) {
			status.code += ";\n";
		}
		// Flush frees deferred from mv call sites inside this statement
		// (VALUE-struct string fields — see build_access_node /
		// build_function_call_node). Appending them at the call itself would
		// break the surrounding expression.
		if (status.pending_string_releases?.length) {
			status.code += status.pending_string_releases.join("\n") + "\n";
			status.pending_string_releases.length = 0;
		}
		if (status.pending_mv_owns_sets?.length) {
			status.code += status.pending_mv_owns_sets.join("\n") + "\n";
			status.pending_mv_owns_sets.length = 0;
		}
		status.code += discard_use_suffix(node);
	}
}

/** An `if`/`match`/`switch` that gives a value. */
function is_value_flow(node: BaseNode): boolean {
	return (
		(node.node_type === "if" || node.node_type === "match" || node.node_type === "switch") &&
		!!(node as IfElseNode | MatchNode | SwitchNode).return_type
	);
}

/** An element of an array literal or a variadic pack: C has no statement there,
 *  so a value flow joins into a temp of its own. */
export function build_element(node: BaseNode, status: BuildStatus): void {
	if (is_value_flow(node)) build_flow_value_expr(node, status);
	else build_node(node, status);
}

/**
 * A value-position `if`/`match`/`switch` inside a condition (`while if c ->
 * ok(i) else -> false`): no declaration supplies a join slot, and C has no
 * statement in expression position, so it joins into a temp inside a
 * statement expression. Only the taken arm runs, temps and all.
 */
function is_condition_value_flow(node: BaseNode, status: BuildStatus): boolean {
	if ((node as IfElseNode).lazy_scope) return true;
	if (!status.in_condition || status.return_assign) return false;
	const n = node as { in_statement_position?: boolean; is_statement?: boolean };
	return !n.in_statement_position && !n.is_statement;
}

function build_flow_value_expr(node: BaseNode, status: BuildStatus): void {
	const type = (node as IfElseNode | MatchNode | SwitchNode).return_type;
	if (!type.name || type.name === "void") {
		// Branches that only do something: there is no value to join.
		const old_in_condition = status.in_condition;
		const old_return_assign = status.return_assign;
		status.in_condition = false;
		status.return_assign = undefined;
		status.code += "({ ";
		build_node(node, status);
		status.code += " })";
		status.return_assign = old_return_assign;
		status.in_condition = old_in_condition;
		return;
	}
	const temp = `_flow_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	status.code += "({ ";
	// An `mv struct` parameter is a pointer; a value of one isn't.
	const by_value =
		!type.is_array && !type.is_ref && !type.is_view && !type.is_pointer
			? structs_named(status.structs, type.name).find(
					(s) => !s.is_simple_type && !s.is_generic && !s.is_class,
				)
			: undefined;
	if (by_value) status.code += `struct ${by_value.name} ${temp}`;
	else build_parameter_node(new ParameterNode(node.start, temp, type), status);
	status.code += ";\n";
	const old_in_condition = status.in_condition;
	const old_return_assign = status.return_assign;
	status.in_condition = false;
	status.return_assign = temp;
	const lazy = (node as IfElseNode).lazy_scope;
	const old_flag = status.return_assign_flag;
	// Arms that can be null each set a flag: the reader's, as a nullable call
	// does, or one nobody reads.
	const old_call_flag = status.current_nullable_call_flag;
	if (is_nullable_flagged_type(type, status) || is_nullable_enum_with_data(type, status)) {
		if (!old_call_flag) {
			status.code += `unsigned char ${temp}_has __attribute__((unused)) = 0;\n`;
		}
		status.return_assign_flag = old_call_flag ?? `${temp}_has`;
		status.current_nullable_call_flag = undefined;
	}
	const old_owned = status.join_needs_owned_string;
	const old_tuple = status.tuple_join_owned;
	// The value this joins into isn't the one an enclosing join copies strings for.
	const joins_string = type.name === "string" && !type.is_array;
	if (!joins_string || lazy) status.join_needs_owned_string = joins_string;
	if (lazy) {
		status.return_assign_flag = undefined;
		status.tuple_join_owned = undefined;
	}
	if (lazy) build_if_else_node(node as IfElseNode, status);
	else build_node(node, status);
	status.return_assign_flag = old_flag;
	status.current_nullable_call_flag = old_call_flag;
	status.join_needs_owned_string = old_owned;
	status.tuple_join_owned = old_tuple;
	status.return_assign = old_return_assign;
	status.in_condition = old_in_condition;
	status.code += ` ${temp}; })`;
}

/** `[ .. mv a, … ]`: the copy owns what `a` owned, so `a`'s scope exit must not free it. */
function release_moved_base(base: BaseNode, status: BuildStatus): void {
	if (base.node_type !== "value" || !(base as ValueNode).is_moved) return;
	const donor = (base as ValueNode).value;
	const flag = status.c_mv_owns_flags?.get(donor);
	if (flag) {
		status.pending_mv_owns_sets ??= [];
		status.pending_mv_owns_sets.push(`${flag} = 1;`);
	} else {
		splice_decl_from_c_scopes(status, donor);
	}
}
