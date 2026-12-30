import { structs_named } from "../../build_common/structs_named.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type GroupedNode from "../../nodes/GroupedNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import type RawNode from "../../nodes/RawNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { find_struct } from "./flow_bounds.ts";

/**
 * The runtime functions that let other tasks run before they return. Every
 * library function that waits does it through one of these, so which ones do
 * is worked out rather than listed. A new one in the runtime goes here.
 */
const WAITS =
	/\b_*nomen_(?:fiber_yield|fiber_waitq_park|fiber_pause|future_wait|future_join|io_wait|mutex_lock|select_wait|sleep_ms)/;

const found = new WeakMap<object, { waits: Set<string>; asked: Map<FunctionNode, boolean> }>();

/** Whether the library function `func` may wait. */
export function library_waits(func: FunctionNode, status: CheckStatus): boolean {
	const root = status.stack[0];
	let known = found.get(root);
	if (!known) found.set(root, (known = { waits: find_waits(status), asked: new Map() }));
	let waits = known.asked.get(func);
	if (waits === undefined) {
		const owner = status.structs.find((s) => s.functions.includes(func));
		waits = known.waits.has(key_of(func, owner));
		known.asked.set(func, waits);
	}
	return waits;
}

/** One name for a generic's method and each of its instances. */
function key_of(func: FunctionNode, owner: StructNode | undefined): string {
	return `${owner ? (owner.generic_name ?? owner.name) : ""}.${func.specialization_of ?? func.name}`;
}

interface CallSite {
	func: FunctionNode;
	owner?: StructNode;
	/** What a method is called on. */
	target?: BaseNode;
}

function find_waits(status: CheckStatus): Set<string> {
	const waits = new Set<string>();
	const pending: { name: string; owner?: string }[] = [];
	const add = (func: FunctionNode, owner?: StructNode): void => {
		const key = key_of(func, owner);
		if (waits.has(key)) return;
		waits.add(key);
		pending.push({ name: func.name, owner: owner && (owner.generic_name ?? owner.name) });
	};
	// Every call, by the name called. A receiver's type is only worked out for a
	// name that something which waits has.
	const calls = new Map<string, CallSite[]>();
	const visit = (node: BaseNode, func: FunctionNode, owner?: StructNode): void => {
		if (node.node_type === "raw" && WAITS.test((node as RawNode).value)) add(func, owner);
		let name: string | undefined;
		let target: BaseNode | undefined;
		if (node.node_type === "func_call") ({ name } = node as FunctionCallNode);
		if (node.node_type === "access" && (node as AccessNode).access.node_type === "access_func") {
			({ name } = (node as AccessNode).access);
			({ target } = node as AccessNode);
			if (WAITS.test(name)) add(func, owner);
		}
		if (name) {
			const sites = calls.get(name);
			if (sites) sites.push({ func, owner, target });
			else calls.set(name, [{ func, owner, target }]);
		}
		for (const child of child_nodes(node)) visit(child, func, owner);
	};
	for (const func of status.functions) {
		if (func.is_library) for (const node of func.statements ?? []) visit(node, func);
	}
	for (const owner of status.structs) {
		if (!owner.is_library) continue;
		for (const func of owner.functions) {
			for (const node of func.statements ?? []) visit(node, func, owner);
		}
	}
	const locals = new Map<FunctionNode, Map<string, BaseNode[]>>();
	while (pending.length) {
		const { name, owner: waiting } = pending.pop()!;
		for (const { func, owner, target } of calls.get(name) ?? []) {
			if (!target !== !waiting) continue;
			if (target) {
				let declared = locals.get(func);
				if (!declared) locals.set(func, (declared = declared_in(func.statements ?? [])));
				const type = receiver_of(target, func, owner, status, declared);
				if (type && (type.generic_name ?? type.name) !== waiting) continue;
				if (!type && is_reflected(target, func, declared)) continue;
			}
			add(func, owner);
		}
	}
	return waits;
}

/** `field` in `#for field of META.info(T).fields`: its `get` isn't a method. */
function is_reflected(
	target: BaseNode,
	func: FunctionNode,
	locals: Map<string, BaseNode[]>,
): boolean {
	if (target.node_type !== "value") return false;
	const name = (target as ValueNode).value;
	return name === "field" && !locals.has(name) && !func.params.some((p) => p.name === name);
}

/** The type a library method is called on, as far as its body says. */
function receiver_of(
	target: BaseNode | undefined,
	func: FunctionNode,
	owner: StructNode | undefined,
	status: CheckStatus,
	locals: Map<string, BaseNode[]>,
	depth = 0,
): StructNode | undefined {
	if (!target || depth > 8) return undefined;
	const of = (node: BaseNode | undefined): StructNode | undefined =>
		receiver_of(node, func, owner, status, locals, depth + 1);
	const named = (name: string): StructNode | undefined => structs_named(status.structs, name).at(0);
	switch (target.node_type) {
		case "value": {
			const { value: name, type } = target as ValueNode;
			if (name === "self") return owner;
			const param = func.params.find((p) => p.name === name);
			if (param) return known(param.type, status);
			for (const node of locals.get(name) ?? []) {
				const decl = node as DeclarationNode;
				const found = known(decl.type, status) ?? of(decl.value);
				if (found) return found;
			}
			return named(String(name)) ?? known(type, status);
		}
		case "grouped":
			return of((target as GroupedNode).value);
		// `Tcp.accept(…)!` and `x !! y` have the type of what they unwrap.
		case "op":
			return of((target as OperationNode).left_value);
		case "func_call": {
			const { name } = target as FunctionCallNode;
			const called = status.functions.find((f) => f.name === name && f.is_library);
			return named(name) ?? (name.startsWith("_string_") ? named("string") : known_result(called));
		}
		case "access": {
			const { target: base, access } = target as AccessNode;
			const type = of(base);
			if (access.node_type === "access_field") {
				return known(type?.fields.find((f) => f.name === access.name)?.type, status);
			}
			return known_result(type?.functions.find((f) => f.name === access.name));
		}
	}
	return undefined;

	function known_result(called: FunctionNode | undefined): StructNode | undefined {
		return known(called?.return_type, status);
	}
}

function known(type: Type | undefined, status: CheckStatus): StructNode | undefined {
	return type?.name ? (find_struct(type, status) as StructNode | undefined) : undefined;
}

function declared_in(nodes: BaseNode[], into = new Map<string, BaseNode[]>()) {
	for (const node of nodes) {
		if (node.node_type === "declare") {
			const { name } = node as DeclarationNode;
			into.set(name, [...(into.get(name) ?? []), node]);
		}
		declared_in(child_nodes(node), into);
	}
	return into;
}

/** Every library function that may wait, for a test to compare. */
export function all_library_waits(status: CheckStatus): string[] {
	return [...find_waits(status)].sort();
}
