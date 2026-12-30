import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import type AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes, is_ast_node } from "../nodes/child_nodes.ts";
import { clone_type } from "../nodes/clone_node.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type ParameterNode from "../nodes/ParameterNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { BACK_REFS } from "./reroot_carried_adds.ts";

/** An argument of a `ref T?` parameter whose null flag is kept beside the value. */
export interface RefNullableArg {
	index: number;
	param: ParameterNode;
}

/** The node a call's arguments and their stamps are on. */
type Call = BaseNode & { params: BaseNode[]; ref_nullable_args?: RefNullableArg[] };

type Undo = (() => void)[];

/**
 * A nullable number, enum or struct is a value and a null flag, which a
 * variable keeps apart: one address can't reach both. A `ref T?` parameter of
 * such a type takes the address of a `_Wrap_T_opt { T? value }` instead, and
 * the body's `s` becomes `s.value`. The call copies the variable into a
 * wrapper and back (each backend's with_ref_nullable_args), but for a
 * parameter passed on, which is a wrapper already. Returns what undoes the
 * rewrite (the AST is shared between builds).
 */
export function wrap_ref_nullables(root: BaseNode): () => void {
	const undo: Undo = [];
	const funcs: FunctionNode[] = [];
	const seen = new Set<BaseNode>();
	const params = new Set<ParameterNode>();
	const visit = (node: BaseNode): void => {
		if (seen.has(node)) return;
		seen.add(node);
		if (node.node_type === "func") funcs.push(node as FunctionNode);
		if (node.node_type === "param") note(node as ParameterNode);
		for (const { param } of (node as Call).ref_nullable_args ?? []) note(param);
		for (const child of child_nodes(node, BACK_REFS)) visit(child);
	};
	const note = (param: ParameterNode): void => {
		if (param.null_wrapper) params.add(param);
	};
	visit(root);
	for (const func of funcs) {
		for (const param of func.params) {
			note(param);
			if (!param.null_wrapper) continue;
			const wrapper = wrapper_type(param.null_wrapper, true);
			const wrapped = { name: param.name, type: param.type, wrapper };
			wrap_uses(func.statements ?? [], wrapped, undo);
		}
	}
	for (const param of params) {
		const type = param.type;
		param.type = wrapper_type(param.null_wrapper!, true);
		undo.push(() => {
			param.type = type;
		});
	}
	return () => undo.reverse().forEach((restore) => restore());
}

function wrapper_type(name: string, is_ref: boolean): Type {
	const type = new Type(name);
	type.is_ref = is_ref;
	return type;
}

/** A variable of `type` held in the `value` field of a `wrapper` of the same name. */
export interface WrappedVariable {
	name: string;
	type: Type;
	wrapper: Type;
	/** A file-scope variable. Locals of its name in the program's code have been
	 *  renamed, so only a generated function (a `copy`) can still have one. */
	is_global?: boolean;
}

/** Make every use of `variable` in `nodes` read or write its wrapper's value. */
export function wrap_uses(nodes: BaseNode[], variable: WrappedVariable, undo: Undo): void {
	const { name, wrapper } = variable;
	const seen = new Set<object>();
	const is_use = (node: unknown): node is ValueNode =>
		is_ast_node(node) && node.node_type === "value" && (node as ValueNode).value === name;
	const bare = (use: BaseNode): ValueNode => new ValueNode(use.start, name, clone_type(wrapper));
	const read = (use: ValueNode, stored: boolean): AccessNode => {
		// A store sets the flag, whatever the variable is known to hold.
		const type = clone_type(
			stored || !use.type.name || use.type.is_array ? variable.type : use.type,
		);
		type.is_ref = false;
		const access = new AccessNode(
			use.start,
			bare(use),
			new AccessFieldNode(use.start, "value", type),
		);
		access.is_moved = use.is_moved;
		return access;
	};
	const visit = (holder: Record<string, unknown> | unknown[]): void => {
		if (seen.has(holder)) return;
		seen.add(holder);
		if (is_ast_node(holder)) {
			const inner = holder as BaseNode as FunctionNode;
			if (inner.node_type === "func") {
				if (inner.params.some((p) => p.name === name)) return;
				if (variable.is_global && inner.statements.some((s) => declares(s, name))) return;
				for (const capture of inner.captures ?? []) {
					if (capture.name !== name) continue;
					const type = capture.type;
					capture.type = wrapper_type(wrapper.name!, !!type.is_ref);
					undo.push(() => {
						capture.type = type;
					});
				}
			}
			const call = holder as BaseNode as Call;
			for (const arg of call.ref_nullable_args ?? []) {
				if (!is_use(call.params[arg.index])) continue;
				const [args, use, stamps] = [call.params, call.params[arg.index], call.ref_nullable_args];
				args[arg.index] = bare(use);
				seen.add(args[arg.index]);
				call.ref_nullable_args = stamps!.filter((a) => a !== arg);
				undo.push(() => {
					args[arg.index] = use;
					call.ref_nullable_args = stamps;
				});
			}
		}
		for (const [key, value] of Object.entries(holder)) {
			if (!value || typeof value !== "object" || value instanceof Type) continue;
			if (BACK_REFS.includes(key) || key === "ref_nullable_args") continue;
			if (is_use(value)) {
				if (seen.has(value)) continue;
				const stored =
					key === "left_value" && (holder as unknown as AssignmentNode).node_type === "assign";
				const slot = holder as Record<string, unknown>;
				slot[key] = read(value, stored);
				undo.push(() => {
					slot[key] = value;
				});
				if (stored && slot.heap_array_local_store) {
					// It is a field's store now.
					slot.heap_array_local_store = undefined;
					undo.push(() => {
						slot.heap_array_local_store = true;
					});
				}
			} else if (Array.isArray(value) || is_ast_node(value) || is_plain(value)) {
				visit(value as Record<string, unknown>);
			}
		}
	};
	visit(nodes);
}

function declares(node: BaseNode, name: string): boolean {
	return node.node_type === "declare" && (node as DeclarationNode).name === name;
}

/** A `{ condition, branch }` wrapper, as a `switch`'s cases are held in. */
function is_plain(value: object): boolean {
	return Object.getPrototypeOf(value) === Object.prototype;
}
