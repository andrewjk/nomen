import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import is_async_scoped_type from "./is_async_scoped_type.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * Helpers for the `AsyncScoped` escape checks (SPEC, "AsyncScoped"): a
 * started `Task`, or anything holding one, must not outlive the `async`
 * block it was made in.
 */

/** A function type: any func-typed slot can hold a closure. */
function is_func_type(type: Type): boolean {
	// A struct field keeps only the name (`var func (out int) f`).
	return !!type.func_return_type || !!type.func_params || type.name === "func";
}

/**
 * Can a value of this type hold an `AsyncScoped` value? True for an
 * `AsyncScoped` type itself, a generic instantiation over one
 * (`List<Task<int>>`), a struct with such a field (or array of them), and a
 * function type (a closure may capture a task).
 */
export function can_hold_async_scoped(
	type: Type | undefined,
	status: CheckStatus,
	visited: Set<string> = new Set(),
): boolean {
	if (!type) return false;
	if (is_func_type(type)) return true;
	if (is_async_scoped_type(type.name, status)) return true;
	if (type.type_args?.some((t) => can_hold_async_scoped(t, status, visited))) return true;
	const struct = status.structs.find((s) => s.name === type.name);
	if (!struct || visited.has(struct.name)) return false;
	visited.add(struct.name);
	if (struct.source_type_args?.some((t) => can_hold_async_scoped(t, status, visited))) {
		return true;
	}
	// A func field of a struct not checked yet keeps its signature on the
	// declaration (`var func (out int) f`).
	return struct.fields.some(
		(f) =>
			!!(f as { func_return_type?: unknown }).func_return_type ||
			can_hold_async_scoped(f.type, status, visited),
	);
}

/**
 * Does this value hold an `AsyncScoped` value: a task (or struct holding
 * one), a closure that captures one, or a variable bound to such a closure?
 */
export function holds_async_scoped(node: BaseNode | undefined, status: CheckStatus): boolean {
	if (!node) return false;
	if (node.node_type === "func") {
		const captures = (node as FunctionNode).captures ?? [];
		return captures.some(
			(c) => is_async_scoped_type(c.type?.name, status) || holds_by_name(c.name, status),
		);
	}
	if (node.node_type === "value" && holds_by_name(String((node as ValueNode).value), status)) {
		return true;
	}
	return is_async_scoped_type(type_from_value_node(node, status).name, status);
}

function holds_by_name(name: string, status: CheckStatus): boolean {
	return !!status.values.findLast((v) => v.name === name)?.holds_async_scoped;
}

/** The variable at the root of `a`, `a.b.c` or `ref a`, if any. */
export function root_name(node: BaseNode | undefined): string | undefined {
	let n = node as (BaseNode & { target?: BaseNode }) | undefined;
	while (n && n.node_type === "access") n = n.target;
	if (n?.node_type !== "value") return undefined;
	const name = String((n as ValueNode).value);
	return name === "null" ? undefined : name;
}

/** Is `name` declared outside the innermost `async` block (a parameter counts)? */
export function declared_outside_block(name: string | undefined, status: CheckStatus): boolean {
	const scope_depth = status.nursery_scope_depths?.at(-1);
	if (scope_depth === undefined || name === undefined) return false;
	const decl = status.values.findLast((v) => v.name === name);
	return !!decl && (decl.decl_depth ?? 0) < scope_depth;
}

/**
 * Record that a variable holds a closure capturing a task, so moving the
 * variable on is checked like moving the task.
 */
export function mark_holds_async_scoped(
	name: string,
	value: BaseNode | undefined,
	status: CheckStatus,
) {
	// A task is caught by its type; only a closure (or a binding of one)
	// needs the flag.
	if (value?.node_type !== "func" && value?.node_type !== "value") return;
	if (!holds_async_scoped(value, status)) return;
	const decl = status.values.findLast((v) => v.name === name);
	if (decl) decl.holds_async_scoped = true;
}

/** Node fields that point back up or sideways, not at children. */
const NON_CHILD_KEYS = new Set([
	"type",
	"resolved_function",
	"closure_decl",
	"unwrap_source",
	"swap",
]);

function children(node: BaseNode): BaseNode[] {
	const out: BaseNode[] = [];
	for (const [key, v] of Object.entries(node)) {
		if (NON_CHILD_KEYS.has(key) || !v || typeof v !== "object") continue;
		if (Array.isArray(v)) {
			for (const x of v) if (x && typeof x === "object" && "node_type" in x) out.push(x);
		} else if ("node_type" in v) {
			out.push(v as BaseNode);
		}
	}
	return out;
}

/** Does `node` mention any of `names` (as a variable, anywhere inside)? */
function mentions(
	node: BaseNode | undefined,
	names: Set<string>,
	seen = new Set<BaseNode>(),
): boolean {
	if (!node || seen.has(node)) return false;
	seen.add(node);
	if (node.node_type === "value" && names.has(String((node as ValueNode).value))) return true;
	return children(node).some((c) => mentions(c, names, seen));
}

function walk(node: BaseNode, visit: (n: BaseNode) => void, seen = new Set<BaseNode>()) {
	if (seen.has(node)) return;
	seen.add(node);
	visit(node);
	for (const c of children(node)) walk(c, visit, seen);
}

/** The variable at the root of a place: `a`, `ref a`, `a.b.c` (fields only). */
function place_root(node: BaseNode | undefined): string | undefined {
	let n = node as (BaseNode & { target?: BaseNode; access?: BaseNode }) | undefined;
	while (n && n.node_type === "access") {
		if (n.access?.node_type !== "access_field") return undefined;
		n = n.target;
	}
	return root_name(n);
}

interface CallShape {
	name: string;
	receiver?: BaseNode;
	args: BaseNode[];
	bare: boolean;
}

function call_shape(node: BaseNode): CallShape | undefined {
	if (node.node_type === "func_call") {
		const call = node as BaseNode & { name: string; params: BaseNode[]; qualifier?: string };
		return { name: call.name, args: call.params ?? [], bare: !call.qualifier };
	}
	if (node.node_type === "access") {
		const access = node as BaseNode & { target: BaseNode; access: BaseNode };
		if (access.access?.node_type !== "access_func") return undefined;
		const call = access.access as BaseNode & { name: string; params: BaseNode[] };
		return { name: call.name, receiver: access.target, args: call.params ?? [], bare: false };
	}
	return undefined;
}

/**
 * Can `func`'s body move the `moved` parameter's value into one of its
 * `containers` parameters (by index; `self` for a receiver)? Read off the
 * body: the value (and every local it reaches, or a closure capturing it)
 * must not be stored into anything rooted at a container (or a `ref` local
 * aliasing one), nor handed to a call that also gets a container, unless
 * that call is a user function whose own body is shown not to store it.
 * A function without a body (foreign, a trait requirement) or from the
 * library is assumed to store.
 */
export function body_may_store(
	func: FunctionNode,
	moved: number,
	containers: number[],
	status: CheckStatus,
	depth = 0,
): boolean {
	if (func.is_library || !func.statements?.length || depth > 8) return true;
	const param_name = (i: number) => func.params[i]?.name;
	const tainted = new Set([param_name(moved)].filter((n): n is string => !!n));
	const roots = new Set(containers.map(param_name).filter((n): n is string => !!n));
	if (!tainted.size) return true;
	const body = { node_type: "block", statements: func.statements } as unknown as BaseNode;
	// Spread the taint (locals the value reaches) and container aliases to a
	// fixed point.
	for (let changed = true; changed;) {
		changed = false;
		walk(body, (n) => {
			let target: string | undefined;
			let value: BaseNode | undefined;
			let binds_ref = false;
			if (n.node_type === "declare") {
				const d = n as BaseNode & {
					name: string;
					value?: BaseNode;
					declaration?: string;
					is_ref_binding?: boolean;
				};
				target = d.name;
				value = d.value;
				binds_ref = d.declaration === "ref" || !!d.is_ref_binding;
			} else if (n.node_type === "assign") {
				const a = n as BaseNode & { left_value: BaseNode; right_value: BaseNode };
				target = root_name(a.left_value);
				value = a.right_value;
				if (target && roots.has(target)) return;
			}
			if (!target || !value) return;
			if (!tainted.has(target) && mentions(value, tainted)) {
				tainted.add(target);
				changed = true;
			}
			// Only a `ref` binding aliases a container (a copy of a field is
			// its own value).
			const alias = binds_ref ? place_root(value) : undefined;
			if (!roots.has(target) && alias && roots.has(alias)) {
				roots.add(target);
				changed = true;
			}
		});
	}
	let stores = false;
	walk(body, (n) => {
		if (stores) return;
		if (n.node_type === "assign") {
			const a = n as BaseNode & { left_value: BaseNode; right_value: BaseNode };
			const target = root_name(a.left_value);
			if (target && roots.has(target) && mentions(a.right_value, tainted)) stores = true;
			return;
		}
		const call = call_shape(n);
		if (!call) return;
		const parts = call.receiver ? [call.receiver, ...call.args] : call.args;
		// The receiver reaches its root through any chain; an argument only
		// as a place (`outer`, `ref outer.items`): `outer.length` passed on
		// is a value read off it.
		const into = parts.flatMap((p, i) => {
			const r = i === 0 && call.receiver ? root_name(p) : place_root(p);
			return r && roots.has(r) ? [i] : [];
		});
		const from = parts.flatMap((p, i) => (mentions(p, tainted) ? [i] : []));
		if (!into.length || !from.length) return;
		if (into.some((i) => from.includes(i))) {
			// The same argument both reaches the container and carries the
			// value (`outer.push(t)` has them apart; `f(ref holder_with_t)`).
			stores = true;
			return;
		}
		// A user function called by name: read its body in turn.
		const candidates = call.bare
			? status.functions.filter((f) => f.name === call.name && !call.receiver)
			: [];
		// The same declaration can be listed more than once; read each copy.
		const one_decl =
			candidates.length > 0 && candidates.every((c) => c.start === candidates[0].start);
		if (!one_decl || candidates.some((c) => c.params.length !== parts.length)) {
			stores = true;
			return;
		}
		for (const callee of candidates) {
			const callee_into = into.filter((i) => callee.params[i]?.type.is_ref);
			if (!callee_into.length) continue;
			if (from.some((i) => body_may_store(callee, i, callee_into, status, depth + 1))) {
				stores = true;
			}
		}
	});
	return stores;
}
