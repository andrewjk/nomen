import type ArrayValuesNode from "../../nodes/ArrayValuesNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/*
 * A local `const Array<T> t = [...]` of integer, bool or char constants is
 * built on the heap every time its function runs. When the function only
 * READS it, the backends lay it out once as static data instead, in the
 * heap-array layout (the length word, then the elements), and never free it.
 * The binding keeps its `Array<T>` type, so everything that reads an array
 * reads it unchanged.
 *
 * "Only reads" is decided after the body is checked, from every place the
 * name appears: the receiver of a method or field (`t.length`, `t.at(i)`;
 * a `const` binding allows no mutating method), the list of a `for … of`,
 * an operand of an operator (`t + u`, `xs ?? t` borrow it), and an argument
 * the call only borrows (stamped by check_function_call). Anything else —
 * a return, a binding or assignment, an array element, a `mv`, an index,
 * a `match` value — keeps the heap array. A function with a closure or a
 * spawned task keeps them all (a capture may outlive the call).
 */

/** The element types a static literal may hold: one fixed-size word each. */
const STATIC_ELEMENT_TYPES = new Set([
	"int",
	"uint",
	"int8",
	"int16",
	"int32",
	"int64",
	"uint8",
	"uint16",
	"uint32",
	"uint64",
	"bool",
	"char",
]);

/** A decimal or hex integer, `true`/`false`, or a one-character char literal. */
const CONSTANT_ELEMENT = /^(-?[0-9]+|0x[0-9a-fA-F]+|true|false|'[^'\\]')$/;

/** Operators that read their operands (assignments are AssignmentNodes). */
const ASSIGNING_OPERATORS = new Set(["=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^="]);

/** Remember a `const` declaration that may become static data. */
export function note_static_array_candidate(decl: DeclarationNode, status: CheckStatus): void {
	if (!status.static_array_candidates) return;
	if (
		decl.value?.node_type === "array" &&
		decl.type.storage_kind === "heap_array" &&
		!decl.type.elem &&
		!decl.type.is_view &&
		!decl.type.is_ref &&
		!decl.type.is_nullable_array &&
		STATIC_ELEMENT_TYPES.has(decl.type.name) &&
		constant_elements(decl.value as ArrayValuesNode)
	) {
		status.static_array_candidates.push(decl);
	}
}

/** Whether `statements` hold a closure or a spawned task (before checking). */
export function has_captures(statements: BaseNode[]): boolean {
	let found = false;
	const seen = new Set<object>();
	const walk = (value: unknown): void => {
		if (found || !value || typeof value !== "object" || seen.has(value)) return;
		seen.add(value);
		if (Array.isArray(value)) {
			for (const item of value) walk(item);
			return;
		}
		const kind = (value as BaseNode).node_type;
		if (kind === "func" || kind === "spawn" || kind === "async_block") {
			found = true;
			return;
		}
		for (const key of Object.keys(value)) {
			if (!SKIPPED_KEYS.has(key)) walk((value as Record<string, unknown>)[key]);
		}
	};
	walk(statements);
	return found;
}

/** Mark the candidates of `func` that are only read as static literals. */
export function promote_static_array_literals(func: FunctionNode, status: CheckStatus): void {
	const candidates = status.static_array_candidates;
	if (!candidates?.length) return;
	for (const decl of candidates) {
		if (
			decl.value?.node_type !== "array" ||
			decl.type.storage_kind !== "heap_array" ||
			!constant_elements(decl.value as ArrayValuesNode)
		) {
			continue;
		}
		if (only_read(func.statements, decl, status.static_array_borrows)) {
			decl.is_static_array_literal = true;
		}
	}
}

function constant_elements(values: ArrayValuesNode): boolean {
	return (
		values.values.length > 0 &&
		values.values.every(
			(v) =>
				v.node_type === "value" &&
				typeof (v as ValueNode).value === "string" &&
				CONSTANT_ELEMENT.test((v as ValueNode).value),
		)
	);
}

/** Links out of the tree (or back up it) that the walk must not follow. */
const SKIPPED_KEYS = new Set(["scope", "type", "resolved_function", "parent", "unwrap_source"]);

/** Whether every place `decl`'s name appears in `statements` only reads it. */
function only_read(
	statements: BaseNode[],
	decl: DeclarationNode,
	borrows: Set<BaseNode> | undefined,
): boolean {
	const name = decl.name;
	let ok = true;
	const seen = new Set<object>();
	const walk = (value: unknown, parent: BaseNode | undefined, key: string): void => {
		if (!ok || !value || typeof value !== "object" || seen.has(value)) return;
		seen.add(value);
		if (value instanceof Map) {
			for (const item of value.values()) walk(item, parent, key);
			return;
		}
		if (Array.isArray(value)) {
			for (const item of value) walk(item, parent, key);
			return;
		}
		const node = value as BaseNode;
		if (node !== decl && node.node_type === "declare" && (node as DeclarationNode).name === name) {
			// Another binding of the same name: don't tell the two apart.
			ok = false;
			return;
		}
		if (node.node_type === "value" && (node as ValueNode).value === name) {
			if (!read_in(node, parent, key, borrows)) ok = false;
			return;
		}
		const is_node = typeof node.node_type === "string";
		for (const k of Object.keys(value)) {
			if (SKIPPED_KEYS.has(k)) continue;
			walk((value as Record<string, unknown>)[k], is_node ? node : parent, is_node ? k : key);
		}
	};
	for (const statement of statements) walk(statement, undefined, "");
	return ok;
}

/** Whether `ref`, found at `parent[key]`, only reads the array. */
function read_in(
	ref: BaseNode,
	parent: BaseNode | undefined,
	key: string,
	borrows: Set<BaseNode> | undefined,
): boolean {
	if (!parent || ref.is_moved) return false;
	switch (parent.node_type) {
		case "access":
			return key === "target" && !(parent as { is_assign_lhs?: boolean }).is_assign_lhs;
		case "for":
			return key === "list";
		case "op":
			return (
				(key === "left_value" || key === "right_value") &&
				!ASSIGNING_OPERATORS.has((parent as OperationNode).op)
			);
		case "func_call":
		case "access_func":
			return key === "params" && !!borrows?.has(ref);
		default:
			return false;
	}
}
