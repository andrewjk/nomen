import type AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import { clone_type } from "../nodes/clone_node.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type OperationNode from "../nodes/OperationNode.ts";
import type ParameterNode from "../nodes/ParameterNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type TraitNode from "../nodes/TraitNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { mono_type_name } from "./mono_name.ts";
import { BACK_REFS } from "./reroot_carried_adds.ts";
import { moved_param_is_consumed } from "./scan_moved_param_consumed.ts";

/** Prefixes a parameter `localize_moved_params` moved into a local of its old name. */
const LOCALIZED_PREFIX = "_mvp_";

/** Whether `param` was moved into a local, which frees it (or tracks that it was moved on). */
export function is_localized_param(param: ParameterNode): boolean {
	return param.name.startsWith(LOCALIZED_PREFIX);
}

/**
 * A `mv struct` parameter belongs to the function, which frees it unless its
 * body gives it away. One given away on some paths only (`if c -> mv a else ->
 * mv b`), or perhaps not at all (`len(a)`), is first moved into a local of the
 * same name: a local tracks at run time whether it was moved. Returns what
 * undoes the rewrite (the AST is shared between builds).
 */
export function localize_moved_params(root: BaseNode): () => void {
	const undo: (() => void)[] = [];
	const funcs: FunctionNode[] = [];
	const structs: StructNode[] = [];
	const traits: TraitNode[] = [];
	const seen = new Set<BaseNode>();
	// (Types may be declared inside a function.)
	const visit = (node: BaseNode): void => {
		if (seen.has(node)) return;
		seen.add(node);
		if (node.node_type === "func") funcs.push(node as FunctionNode);
		if (node.node_type === "struct") structs.push(node as StructNode);
		if (node.node_type === "trait") traits.push(node as TraitNode);
		for (const child of child_nodes(node, BACK_REFS)) visit(child);
	};
	visit(root);
	for (const func of funcs) localize(func, structs, traits, undo);
	return () => undo.forEach((restore) => restore());
}

function localize(
	func: FunctionNode,
	structs: StructNode[],
	traits: TraitNode[],
	undo: (() => void)[],
): void {
	if (func.is_generic || func.is_foreign || func.body_skipped || !func.statements?.length) return;
	// Raw code reads its parameters by name.
	if (contains(func.statements, (n) => n.node_type === "raw")) return;
	const moves: DeclarationNode[] = [];
	for (const param of func.params) {
		const struct = param_struct(param, structs);
		if (!struct || moved_at_top(func.statements, param.name)) continue;
		if (contains(func.statements, (n) => is_buffer_store(n, param.name))) continue;
		// (The backends free an unconsumed parameter where it is, but for a `T?`.)
		const consumed = moved_param_is_consumed(func, param.name, struct.name, structs, traits);
		if (!consumed && !param.type.is_nullable) continue;
		const name = param.name;
		param.name = `${LOCALIZED_PREFIX}${name}`;
		undo.push(() => (param.name = name));
		// (A lambda reads the local by value, not through the parameter's pointer.)
		for (const lambda of nested_funcs(func.statements)) {
			for (const capture of lambda.captures ?? []) {
				if (capture.name !== name || !capture.by_address) continue;
				capture.by_address = undefined;
				undo.push(() => (capture.by_address = true));
			}
		}
		const value = new ValueNode(param.start, param.name, clone_type(param.type));
		value.is_moved = true;
		moves.push(
			new DeclarationNode(param.start, "private", "var", name, clone_type(param.type), value),
		);
	}
	if (!moves.length) return;
	const statements = func.statements;
	func.statements = [...moves, ...statements];
	undo.push(() => (func.statements = statements));
}

function nested_funcs(nodes: BaseNode[]): FunctionNode[] {
	return nodes.flatMap((node) => [
		...(node.node_type === "func" ? [node as FunctionNode] : []),
		...nested_funcs(child_nodes(node, BACK_REFS)),
	]);
}

/** The struct of a `mv` parameter that the function has to free. */
function param_struct(param: ParameterNode, structs: StructNode[]): StructNode | undefined {
	const { type } = param;
	if (!param.is_moved || param.is_self_param || param.is_variadic || param.is_ref) return undefined;
	if (type.is_array || type.is_ref || type.is_view || type.is_pointer) return undefined;
	const name = mono_type_name(type);
	return structs.find(
		(s) =>
			s.name === name &&
			s.is_owning &&
			!s.is_class &&
			!s.is_simple_type &&
			!s.is_generic &&
			!name.startsWith("_Tuple_") &&
			!name.startsWith("_Anon_"),
	);
}

const BRANCHES = new Set(["if", "match", "switch", "while", "for", "func", "block", "spawn"]);

/** Whether every path through `statements` moves `name`: a plain statement does, before any branch. */
function moved_at_top(statements: BaseNode[], name: string): boolean {
	for (const statement of statements) {
		if (contains([statement], (n) => BRANCHES.has(n.node_type) || leaves_early(n))) return false;
		if (contains([statement], (n) => is_move_of(n, name))) return true;
	}
	return false;
}

function leaves_early(node: BaseNode): boolean {
	return (
		node.node_type === "op" && ["??", "!!", "p!", "&&", "||"].includes((node as OperationNode).op)
	);
}

function is_move_of(node: BaseNode, name: string): boolean {
	const is_name = (n: BaseNode | null | undefined) =>
		n?.node_type === "value" && (n as ValueNode).value === name;
	if (is_name(node)) return !!node.is_moved;
	if (node.node_type === "return") return is_name((node as { value?: BaseNode } & BaseNode).value);
	const call = node as { params?: BaseNode[]; move_param_indices?: number[] };
	return !!call.move_param_indices?.some((i) => is_name(call.params?.[i]));
}

/**
 * The library's containers hand a parameter to their buffer without `mv`
 * (`items.store_take(i, value)`), and it clears the caller's storage: that
 * has to stay the parameter itself.
 */
function is_buffer_store(node: BaseNode, name: string): boolean {
	if (node.node_type !== "access_func") return false;
	const call = node as AccessFunctionCallNode;
	return (
		["store_take", "store", "replace"].includes(call.name) &&
		call.params.some((p) => p.node_type === "value" && (p as ValueNode).value === name)
	);
}

function contains(nodes: BaseNode[], test: (node: BaseNode) => boolean): boolean {
	return nodes.some((node) => test(node) || contains(child_nodes(node, BACK_REFS), test));
}
