import { has_null_chain } from "../build_common/null_chain.ts";
import panic_place from "../build_common/panic_place.ts";
import { lazy_scope_value } from "../build_common/string_return_analysis.ts";
import type AccessNode from "../nodes/AccessNode.ts";
import type AnonStructNode from "../nodes/AnonStructNode.ts";
import type ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import type AssignmentNode from "../nodes/AssignmentNode.ts";
import type AsyncBlockNode from "../nodes/AsyncBlockNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type CastNode from "../nodes/CastNode.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type ForLoopNode from "../nodes/ForLoopNode.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type GroupedNode from "../nodes/GroupedNode.ts";
import type IfElseNode from "../nodes/IfElseNode.ts";
import type OperationNode from "../nodes/OperationNode.ts";
import type PanicNode from "../nodes/PanicNode.ts";
import type RangeNode from "../nodes/RangeNode.ts";
import type ReturnNode from "../nodes/ReturnNode.ts";
import type SpawnNode from "../nodes/SpawnNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type TodoNode from "../nodes/TodoNode.ts";
import type TraitNode from "../nodes/TraitNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import type WhileLoopNode from "../nodes/WhileLoopNode.ts";
import build_access_node from "./build_access_node.ts";
import build_array_values_node from "./build_array_values_node.ts";
import build_assignment_node from "./build_assignment_node.ts";
import build_async_block_node, { build_async_block_expression } from "./build_async_block_node.ts";
import build_break_node from "./build_break_node.ts";
import build_cast_node from "./build_cast_node.ts";
import build_continue_node from "./build_continue_node.ts";
import build_declaration_node from "./build_declaration_node.ts";
import build_for_loop_node from "./build_for_loop_node.ts";
import build_function_call_node, { override_fields } from "./build_function_call_node.ts";
import build_function_node, { build_function_expression } from "./build_function_node.ts";
import build_grouped_node from "./build_grouped_node.ts";
import { build_if_expression } from "./build_if_else_node.ts";
import build_if_else_node from "./build_if_else_node.ts";
import { build_match_expression } from "./build_match_node.ts";
import { build_match_statement } from "./build_match_node.ts";
import build_null_chain from "./build_null_chain.ts";
import build_operation_node from "./build_operation_node.ts";
import build_panic_node from "./build_panic_node.ts";
import build_return_node from "./build_return_node.ts";
import build_struct_node from "./build_struct_node.ts";
import { build_trait_defaults } from "./build_struct_node.ts";
import { build_switch_expression } from "./build_switch_node.ts";
import { build_switch_statement } from "./build_switch_node.ts";
import build_todo_node from "./build_todo_node.ts";
import build_value_node from "./build_value_node.ts";
import build_while_loop_node from "./build_while_loop_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { with_trait_table } from "./library_traits.ts";
import { source_map_marker } from "./source_map.ts";
import { stamped_type } from "./types.ts";

/** A source-map marker in front of a call expression in a debug build:
 *  the debugger can then stop on, and step into, each call of a statement
 *  (column breakpoints), not only the statement's first. */
function call_marker(node: BaseNode, status: BuildStatus): string {
	return status.debug_map && node.start > 0 ? source_map_marker(node.start) : "";
}

/** A method call; in a debug build, a library panic inside it says it was called
 *  from there. */
function library_call(node: AccessNode, status: BuildStatus): string {
	const text = build_access_node(node, status);
	const receiver = stamped_type(node.target)?.name;
	if (status.structs.some((s) => s.name === receiver)) return text;
	const place = status.debug_map && panic_place(status.root, node.start);
	return place ? `__end_call(__begin_call(${JSON.stringify(place)}), ${text})` : text;
}

/** A statement that ends the program with `message` (its source text, escapes and all). */
export function panic_call(message: string, start: number, status: BuildStatus): string {
	return `__panic(${expr(new ValueNode(0, `"${message}"`), status)}${place_argument(start, status)});`;
}

/** A last argument naming the place of `start`, for a function that may panic. */
export function place_argument(start: number, status: BuildStatus): string {
	const place = panic_place(status.root, start);
	return place ? `, ${JSON.stringify(place)}` : "";
}

/** Append a statement line at the current indentation. */
export function emit(status: BuildStatus, text: string): void {
	let marker = "";
	if (status.pending_loc !== undefined) {
		marker = source_map_marker(status.pending_loc);
		status.pending_loc = undefined;
	}
	status.code += "\t".repeat(status.indent) + marker + text + "\n";
}

/** A fresh generated temp name (`__match_0`, `__switch_1`, …). */
export function next_temp(status: BuildStatus, prefix: string): string {
	const name = `__${prefix}_${status.temp}`;
	status.temp += 1;
	return name;
}

/**
 * Emit an expression-position construct (if/switch/match used as a value) as
 * an IIFE. The builder emits statements into a scratch buffer at one extra
 * indent level; the wrapper becomes a single JS expression.
 */
export function capture_expression(status: BuildStatus, build: () => void): string {
	status.value_iife_depth = (status.value_iife_depth ?? 0) + 1;
	let body: string;
	try {
		body = capture_body(status, build);
	} finally {
		status.value_iife_depth -= 1;
	}
	return `(() => {\n${body}${"\t".repeat(status.indent)}})()`;
}

/**
 * Emit a function body's statements. A `return` inside a value branch (an
 * IIFE) throws `__NomenReturn`; when the body emitted one, wrap it so the
 * function returns that value.
 */
export function emit_function_statements(
	statements: BaseNode[],
	status: BuildStatus,
	func?: FunctionNode,
): void {
	const saved_base = status.function_iife_base;
	const saved_used = status.nonlocal_return_used;
	const saved_loops = status.loop_exits;
	const saved_unit = status.unit_result_fn;
	// An `out ! E` function's bare `return` and its fall-through are the ok
	// UnitResult, not undefined: callers read `.$tag` (`!`, `match`).
	const unit = !!func && returns_unit_result(func, status);
	status.unit_result_fn = unit;
	status.function_iife_base = status.value_iife_depth ?? 0;
	status.nonlocal_return_used = false;
	// A function body starts outside every loop: an enclosing function's
	// loops are not this body's to break.
	status.loop_exits = [];
	const start = status.code.length;
	// A block-local struct's `X_type` descriptor is a `const`: emit the
	// block's structs first, so code above the declaration (the test harness
	// wraps a whole program in `main`) doesn't hit its temporal dead zone.
	// The descriptor only names method functions, which hoist anyway.
	for (const statement of statements) if (statement.node_type === "struct") stmt(statement, status);
	for (const statement of statements) if (statement.node_type !== "struct") stmt(statement, status);
	if (unit) emit(status, "return ({ $tag: 0 });");
	if (status.nonlocal_return_used) {
		const pad = "\t".repeat(status.indent);
		const body = status.code.slice(start);
		status.code =
			status.code.slice(0, start) +
			`${pad}try {\n${body}${pad}} catch (__e) {\n${pad}\tif (__e instanceof __NomenReturn) return __e.value;\n${pad}\tthrow __e;\n${pad}}\n`;
	}
	status.function_iife_base = saved_base;
	status.nonlocal_return_used = saved_used;
	status.loop_exits = saved_loops;
	status.unit_result_fn = saved_unit;
}

/** Whether `func` is declared `out ! E` (its result is a checked UnitResult). */
function returns_unit_result(func: FunctionNode, status: BuildStatus): boolean {
	const name = func.return_type?.name;
	if (!name) return false;
	return status.enums.some((e) => e.name === name && e.template_name === "UnitResult");
}

/**
 * Emit a loop body. A `break`/`continue` inside a value branch (an IIFE)
 * can't jump out of the IIFE, so it throws `__NOMEN_BREAK` /
 * `__NOMEN_CONTINUE`; when the body emitted one, wrap it so the loop turns
 * the sentinel back into the jump. `continue_update` is the clause a
 * `continue` must run first (a `for … of` update that sits after the body).
 */
export function emit_loop_body(
	status: BuildStatus,
	continue_update: string | undefined,
	build: () => void,
): void {
	const frame = { iife_base: status.value_iife_depth ?? 0, used: false };
	(status.loop_exits ??= []).push(frame);
	const start = status.code.length;
	try {
		build();
	} finally {
		status.loop_exits.pop();
	}
	if (frame.used) {
		const pad = "\t".repeat(status.indent);
		const body = status.code.slice(start);
		const update = continue_update ? `${continue_update}; ` : "";
		status.code =
			status.code.slice(0, start) +
			`${pad}try {\n${body}${pad}} catch (__e) {\n` +
			`${pad}\tif (__e === __NOMEN_BREAK) break;\n` +
			`${pad}\tif (__e === __NOMEN_CONTINUE) { ${update}continue; }\n` +
			`${pad}\tthrow __e;\n${pad}}\n`;
	}
}

/** Whether a `break`/`continue` here sits inside a value branch's IIFE, so it
 *  must throw its sentinel instead of jumping (marks the loop to catch it). */
export function loop_exit_is_nonlocal(status: BuildStatus): boolean {
	const frame = status.loop_exits?.[status.loop_exits.length - 1];
	if (!frame || (status.value_iife_depth ?? 0) <= frame.iife_base) return false;
	frame.used = true;
	return true;
}

/** Emit statements into a scratch buffer at one extra indent level and return
 *  the text (used by expression-position function literals and the IIFE
 *  wrapper). */
export function capture_body(status: BuildStatus, build: () => void): string {
	const saved_code = status.code;
	const saved_indent = status.indent;
	status.code = "";
	status.indent = saved_indent + 1;
	build();
	const body = status.code;
	status.code = saved_code;
	status.indent = saved_indent;
	return body;
}

/**
 * Emit a branch's statements. In value mode the branch's LAST statement is
 * its result: a trailing `let` wrapper (the parser's expression statement)
 * becomes `return <expr>;`, an explicit `return` stays as-is, and any other
 * statement is returned as an expression.
 */
export function branch_body(
	statements: BaseNode[],
	status: BuildStatus,
	value_mode: boolean,
): void {
	if (!value_mode) {
		for (const statement of statements) stmt(statement, status);
		return;
	}
	for (let i = 0; i < statements.length; i++) {
		const statement = statements[i];
		const is_last = i === statements.length - 1;
		if (!is_last) {
			stmt(statement, status);
			continue;
		}
		if (statement.node_type === "let") {
			const value = (statement as unknown as { value?: BaseNode }).value;
			emit(status, `return ${value ? expr(value, status) : "undefined"};`);
			return;
		}
		if (
			statement.node_type === "return" ||
			statement.node_type === "break" ||
			statement.node_type === "continue"
		) {
			stmt(statement, status);
			return;
		}
		emit(status, `return ${expr(statement, status)};`);
		return;
	}
	emit(status, "return undefined;");
}

/** Emit the JS expression text for a Nomen expression node. */
export function expr(node: BaseNode, status: BuildStatus): string {
	const text = expr_text(node, status);
	const makes_value =
		node.node_type === "func_call" ||
		(node.node_type === "access" && (node as AccessNode).access.node_type === "access_func");
	return makes_value ? with_trait_table(text, stamped_type(node), status) : text;
}

function expr_text(node: BaseNode, status: BuildStatus): string {
	switch (node.node_type) {
		case "value":
			return build_value_node(node as ValueNode, status);
		case "op":
			return build_operation_node(node as OperationNode, status);
		case "if":
			// Temporaries are built in place here: a scope for them adds nothing.
			if ((node as IfElseNode).lazy_scope) return expr(lazy_scope_value(node)!, status);
			return build_if_expression(node as IfElseNode, status);
		case "switch":
			return build_switch_expression(
				node as unknown as Parameters<typeof build_switch_expression>[0],
				status,
			);
		case "match":
			return build_match_expression(
				node as unknown as Parameters<typeof build_match_expression>[0],
				status,
			);
		case "cast":
			return build_cast_node(node as CastNode, status);
		case "access":
			// A plain member after a `?.` step (`a?.b.c`) continues the chain.
			if (has_null_chain((node as AccessNode).target)) return build_null_chain(node, status);
			if ((node as AccessNode).access.node_type !== "access_func") {
				return build_access_node(node as AccessNode, status);
			}
			return call_marker(node, status) + library_call(node as AccessNode, status);
		case "null_access":
			return build_null_chain(node, status);
		case "func_call":
			return call_marker(node, status) + build_function_call_node(node as FunctionCallNode, status);
		case "array":
			return build_array_values_node(node as ArrayValuesNode, status);
		case "range": {
			const range = node as RangeNode;
			return `__range(${expr(range.left_value, status)}, ${expr(range.right_value, status)})`;
		}
		case "async_block":
			return build_async_block_expression(node as AsyncBlockNode, status);
		case "spawn":
			return expr((node as SpawnNode).call, status);
		case "grouped":
			return build_grouped_node(node as GroupedNode, status);
		case "func":
			return build_function_expression(node as FunctionNode, status);
		case "anon_struct": {
			// `[ .. base, f = v ]`: a copy of the base, then the overrides.
			// (A constructor base is a `func_call` with `field_overrides`.)
			const literal = node as AnonStructNode;
			if (literal.base) {
				return override_fields(`__copy(${expr(literal.base, status)})`, literal.fields, status);
			}
			return `__skip("expression anon_struct")`;
		}
		default:
			return `__skip(${JSON.stringify(`expression ${node.node_type}`)})`;
	}
}

/** Emit a Nomen statement node (with its checker-hoisted allocation temps). */
export function stmt(node: BaseNode, status: BuildStatus): void {
	// The checker hoists sub-expressions (interpolation parts, call args) into
	// `const` temps attached as `allocations`. They must be emitted before the
	// statement that consumes them; the walk is recursive because temps nest
	// (a builder's value, a branch's last expression, …).
	// Hoisted temps are inlined at their reference sites (build_value_node).

	// Debug builds: the statement's first emitted line maps back to its
	// `.nm` position (finalized into a source map by build_js).
	if (status.debug_map && node.start > 0) status.pending_loc = node.start;

	switch (node.node_type) {
		case "declare":
			build_declaration_node(node as DeclarationNode, status);
			return;
		case "assign":
			build_assignment_node(node as AssignmentNode, status);
			return;
		case "if":
			build_if_else_node(node as IfElseNode, status);
			return;
		case "switch":
			build_switch_statement(
				node as unknown as Parameters<typeof build_switch_statement>[0],
				status,
			);
			return;
		case "match":
			build_match_statement(node as unknown as Parameters<typeof build_match_statement>[0], status);
			return;
		case "while":
			build_while_loop_node(node as WhileLoopNode, status);
			return;
		case "for":
			build_for_loop_node(node as ForLoopNode, status);
			return;
		case "return":
			build_return_node(node as ReturnNode, status);
			return;
		case "break":
			build_break_node(node, status);
			return;
		case "continue":
			build_continue_node(node, status);
			return;
		case "panic":
			build_panic_node(node as PanicNode, status);
			return;
		case "todo":
			build_todo_node(node as TodoNode, status);
			return;
		case "func":
			build_function_node(node as FunctionNode, status);
			return;
		case "struct":
			build_struct_node(node as StructNode, status);
			return;
		case "trait":
			build_trait_defaults(node as TraitNode, status);
			return;
		case "enum":
		case "bitset":
		case "extend":
		case "import":
			// Declarations with no JS emission. Using their members falls back
			// to a warning stub at the call site.
			return;
		case "block":
			emit_block(node as BaseNode & { statements?: BaseNode[] }, status);
			return;
		case "async_block":
			build_async_block_node(node as AsyncBlockNode, status);
			return;
		case "spawn":
			emit(status, `${expr((node as SpawnNode).call, status)};`);
			return;
		case "let": {
			// `let` wraps an expression statement (see LetNode); emit the inner
			// expression as the statement.
			const value = (node as unknown as { value?: BaseNode }).value;
			if (value) stmt(value, status);
			return;
		}
		case "raw":
			return;
		default:
			emit(status, `${expr(node, status)};`);
	}
}

export function emit_block(
	node: BaseNode & { statements?: BaseNode[] },
	status: BuildStatus,
): void {
	const statements = node.statements ?? [];
	// A struct declaration inside a block — a nested type, or a `$`-spliced
	// struct generated by a `#for`-unrolled arm — must emit at MODULE level:
	// `function` declarations are block-scoped in strict mode, so a struct
	// emitted inside these braces would be invisible to `main`. Its methods
	// and constructor hoist as module functions; the block's remaining
	// statements keep their scope.
	const hoisted = statements.filter((s) => s.node_type === "struct");
	const rest = statements.filter((s) => s.node_type !== "struct");
	for (const statement of hoisted) stmt(statement, status);
	if (rest.length === 0) return;
	emit(status, "{");
	status.indent += 1;
	for (const statement of rest) stmt(statement, status);
	status.indent -= 1;
	emit(status, "}");
}

export default function build_node(node: BaseNode, status: BuildStatus): void {
	stmt(node, status);
}
