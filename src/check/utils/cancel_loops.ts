import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type WhileLoopNode from "../../nodes/WhileLoopNode.ts";

/**
 * Calls that notice cancellation: the explicit checks, and the waits that
 * return early (or fail with `cancelled`) in a cancelled task.
 */
const CHECKING_CALLS = new Set([
	"check_cancelled",
	"current_cancelled",
	"sleep_ms",
	"receive",
	"result",
	"wait",
	"output",
	"status",
]);

export const UNCANCELLABLE_LOOP_MESSAGE =
	"This loop runs in a task but never checks for cancellation — add `Task.check_cancelled()!` (or poll `Task.current_cancelled()`)";

/**
 * Cancellation is cooperative (docs/CANCELLATION.md): a task that loops
 * without checking keeps whatever waits for it waiting until the cancel
 * watchdog stops the program. Find the `while` loops that can run in a task
 * and never check, directly or through a callee.
 *
 * The analysis is by name and over-approximates in the quiet direction:
 *  - a function runs in a task when a spawn (`Thread(f(..))`,
 *    `Coroutine(f(..))`, `spawn f(..)`, or a spawned lambda) reaches it
 *    through calls by name — the call a spawn wraps runs in the new task,
 *    not in the spawner;
 *  - a loop checks when its condition or body calls a checking call
 *    (CHECKING_CALLS, any receiver) or a user function that does, anywhere
 *    inside it.
 *
 * `for` loops are bounded by their range and left alone, and so are counted
 * `while cond; update` loops. Only the outermost unchecked loop of a nest is
 * reported: one check there is the usual fix.
 */
export default function find_uncancellable_loops(root: BaseNode): WhileLoopNode[] {
	const fns: FunctionNode[] = [];
	collect_user_functions(root, fns, false);
	if (fns.length === 0) return [];

	// Spawn roots: named targets, and spawned lambdas (their own bodies).
	const root_names = new Set<string>();
	const root_lambdas: FunctionNode[] = [];
	walk_all(root, (n) => {
		const target = spawn_target(n);
		if (!target) return;
		if (target.node_type === "func") root_lambdas.push(target as FunctionNode);
		const name = call_name(target);
		if (name) root_names.add(name);
	});
	if (root_names.size === 0 && root_lambdas.length === 0) return [];

	const by_name = new Map<string, FunctionNode[]>();
	for (const fn of fns) {
		const list = by_name.get(fn.name) ?? [];
		list.push(fn);
		by_name.set(fn.name, list);
	}

	// Reachable from a spawn.
	const reach = new Set<FunctionNode>();
	const queue: FunctionNode[] = [...root_lambdas];
	for (const name of root_names) queue.push(...(by_name.get(name) ?? []));
	while (queue.length) {
		const fn = queue.pop()!;
		if (reach.has(fn)) continue;
		reach.add(fn);
		for (const name of called_names(fn.statements)) {
			for (const callee of by_name.get(name) ?? []) if (!reach.has(callee)) queue.push(callee);
		}
	}

	// Functions that check somewhere in their bodies, to a fixed point.
	const checking = new Set<string>();
	for (let changed = true; changed;) {
		changed = false;
		for (const fn of fns) {
			if (checking.has(fn.name)) continue;
			if (called_names(fn.statements).some((c) => CHECKING_CALLS.has(c) || checking.has(c))) {
				checking.add(fn.name);
				changed = true;
			}
		}
	}

	const checks = (loop: WhileLoopNode): boolean => {
		const parts: BaseNode[] = [loop.condition, ...loop.statements];
		if (loop.update) parts.push(loop.update);
		return called_names(parts).some((c) => CHECKING_CALLS.has(c) || checking.has(c));
	};
	// One warning per loop nest: the outermost unchecked loop. A counted
	// `while cond; update` loop is `for`-shaped and skipped, but the loops
	// inside it are still looked at.
	const loops: WhileLoopNode[] = [];
	const visit = (nodes: BaseNode[]): void => {
		for (const n of nodes) {
			if (n.node_type === "func") continue;
			if (n.node_type === "while") {
				const loop = n as WhileLoopNode;
				if (!loop.update && !checks(loop)) {
					loops.push(loop);
					continue;
				}
			}
			visit(child_nodes(n));
		}
	};
	for (const fn of reach) visit(fn.statements);
	return loops.sort((a, b) => a.start - b.start);
}

/** User functions and methods, outside generics; lambdas are reached via spawns. */
function collect_user_functions(node: unknown, out: FunctionNode[], in_generic: boolean): void {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const n of node) collect_user_functions(n, out, in_generic);
		return;
	}
	const n = node as BaseNode & Record<string, unknown>;
	switch (n.node_type) {
		case "root":
			collect_user_functions(n.statements, out, false);
			return;
		case "struct": {
			const struct = n as unknown as StructNode;
			if (struct.is_library) return;
			collect_user_functions(struct.functions, out, in_generic || !!struct.is_generic);
			return;
		}
		case "func": {
			const fn = n as unknown as FunctionNode;
			if (fn.is_library || in_generic || fn.is_generic || fn.type_params?.length) return;
			if (fn.is_foreign || fn.has_body === false) return;
			out.push(fn);
			return;
		}
		default:
			return;
	}
}

/** The call (or lambda) a spawn runs, if `n` is a spawn. */
function spawn_target(n: BaseNode): BaseNode | undefined {
	if (n.node_type === "spawn") return (n as unknown as { call: BaseNode }).call;
	if (n.node_type !== "func_call") return undefined;
	const call = n as unknown as { name: string; params: BaseNode[] };
	if (call.name !== "Thread" && call.name !== "Coroutine") return undefined;
	const arg = call.params[0];
	if (!arg) return undefined;
	if (arg.node_type === "access") return (arg as AccessNode).access ?? arg;
	return arg;
}

function call_name(n: BaseNode): string | undefined {
	if (n.node_type === "func_call" || n.node_type === "access_func") {
		return (n as unknown as { name: string }).name;
	}
	if (n.node_type === "value") return String((n as ValueNode).value);
	return undefined;
}

/**
 * Names called inside `node`, not counting the call a spawn wraps (it runs in
 * the new task) and not entering lambdas.
 */
function called_names(node: BaseNode | BaseNode[]): string[] {
	const spawned = new Set<BaseNode>();
	walk_body(node, (n) => {
		const target = spawn_target(n);
		if (target) spawned.add(target);
	});
	const out: string[] = [];
	walk_body(node, (n) => {
		if (spawned.has(n)) return;
		if (n.node_type === "func_call" || n.node_type === "access_func") {
			out.push((n as unknown as { name: string }).name);
		}
	});
	return out;
}

/** Visit every node below `node`, not entering nested functions (lambdas). */
function walk_body(node: BaseNode | BaseNode[], visit: (n: BaseNode) => void): void {
	const stack: BaseNode[] = Array.isArray(node) ? [...node] : [node];
	while (stack.length) {
		const n = stack.pop();
		if (!n) continue;
		if (n.node_type === "func") continue;
		visit(n);
		stack.push(...child_nodes(n));
	}
}

/** Visit every node in the tree, lambdas and methods included. */
function walk_all(node: BaseNode, visit: (n: BaseNode) => void): void {
	const stack: BaseNode[] = [node];
	const seen = new Set<BaseNode>();
	while (stack.length) {
		const n = stack.pop()!;
		if (seen.has(n)) continue;
		seen.add(n);
		if ((n as { is_library?: boolean }).is_library) continue;
		visit(n);
		stack.push(...child_nodes(n));
	}
}
