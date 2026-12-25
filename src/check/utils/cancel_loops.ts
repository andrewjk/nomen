import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type WhileLoopNode from "../../nodes/WhileLoopNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { find_mono_enum } from "./enum_mono.ts";

export const UNCANCELLABLE_LOOP_MESSAGE =
	"This loop runs in a task but never checks for cancellation — add `Task.check_cancelled()!` (or poll `Task.current_cancelled()`)";

export function uncancellable_sleep_loop_message(sleep: string): string {
	const instead = sleep === "sleep" ? "Task.sleep(length)!" : "Task.sleep_ms(ms)!";
	return `This loop runs in a task but never checks for cancellation — its \`Time.${sleep}\` returns early once the task is cancelled; use \`${instead}\``;
}

export interface UncancellableLoop {
	loop: WhileLoopNode;
	/** The sleep the loop calls directly that doesn't report: `Time.sleep` or `Time.sleep_ms`. */
	sleep?: string;
}

/** A call by name, with its checked return type's name. */
interface Call {
	name: string;
	/** `Time` in `Time.sleep(…)`. */
	target?: string;
	type?: string;
	/**
	 * The result's failure is acted on: propagated with `!`, matched, or
	 * `!! break`/`!! return`. False when it is thrown away (`var _ = …`) or
	 * swallowed by a `!!` fallback value or `!! continue` — the loop goes round
	 * again, so the call can't stop it.
	 */
	handled: boolean;
}

/**
 * Whether a call notices cancellation. The rule is the call's type, not its
 * name: a call whose result can fail with a cancellation reports it — the
 * error is an enum with a `cancelled` case (`Cancelled`, `ChannelError`,
 * `ProcessError`, ...), or a composed set with such a member. Waits that
 * return early without saying so (`wait()`, `Time.sleep`) don't count.
 * `current_cancelled()` is the one name: the `bool` poll says nothing in its
 * type. A user function that checks inside (`checking`) counts too. Either
 * way the result has to be acted on (`Call.handled`).
 */
function is_checking_call(c: Call, checking: Set<string>, status: CheckStatus): boolean {
	if (!c.handled) return false;
	if (c.name === "current_cancelled" || checking.has(c.name)) return true;
	return reports_cancellation(c.type, status);
}

/** The type is a `T ! E` (or unit `! E`) result whose `E` can be a cancellation. */
function reports_cancellation(type_name: string | undefined, status: CheckStatus): boolean {
	if (!type_name) return false;
	const result = find_mono_enum(type_name, status);
	if (result?.template_name !== "Result" && result?.template_name !== "UnitResult") return false;
	const error = result.cases.find((c) => c.name === "fail")?.params[0]?.type.name;
	return error_can_cancel(error, status, 0);
}

function error_can_cancel(name: string | undefined, status: CheckStatus, depth: number): boolean {
	if (!name || depth > 4) return false;
	const error = status.enums.findLast((e) => e.name === name) ?? find_mono_enum(name, status);
	if (!error) return false;
	if (error.cases.some((c) => c.name === "cancelled")) return true;
	// A composed set (`E1, E2`): each case carries a member error enum.
	return error.cases.some((c) => error_can_cancel(c.params[0]?.type.name, status, depth + 1));
}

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
 *  - a loop checks when its condition or body makes a call that reports
 *    cancellation (by its result type: is_checking_call), or calls a user
 *    function that does, anywhere inside it.
 *
 * `for` loops are bounded by their range and left alone, and so are counted
 * `while cond; update` loops. Only the outermost unchecked loop of a nest is
 * reported: one check there is the usual fix.
 */
export default function find_uncancellable_loops(
	root: BaseNode,
	status: CheckStatus,
): UncancellableLoop[] {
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
		for (const { name } of called_names(fn.statements)) {
			for (const callee of by_name.get(name) ?? []) if (!reach.has(callee)) queue.push(callee);
		}
	}

	// Functions that check somewhere in their bodies, to a fixed point.
	const checking = new Set<string>();
	for (let changed = true; changed;) {
		changed = false;
		for (const fn of fns) {
			if (checking.has(fn.name)) continue;
			if (called_names(fn.statements).some((c) => is_checking_call(c, checking, status))) {
				checking.add(fn.name);
				changed = true;
			}
		}
	}

	const loop_calls = (loop: WhileLoopNode): Call[] => {
		const parts: BaseNode[] = [loop.condition, ...loop.statements];
		if (loop.update) parts.push(loop.update);
		return called_names(parts);
	};
	// One warning per loop nest: the outermost unchecked loop. A counted
	// `while cond; update` loop is `for`-shaped and skipped, but the loops
	// inside it are still looked at.
	const loops: UncancellableLoop[] = [];
	const visit = (nodes: BaseNode[]): void => {
		for (const n of nodes) {
			if (n.node_type === "func") continue;
			if (n.node_type === "while") {
				const loop = n as WhileLoopNode;
				const calls = loop.update ? [] : loop_calls(loop);
				if (!loop.update && !calls.some((c) => is_checking_call(c, checking, status))) {
					loops.push({
						loop,
						sleep: calls.find(
							(c) =>
								(c.name === "sleep_ms" || (c.name === "sleep" && c.target === "Time")) &&
								!reports_cancellation(c.type, status),
						)?.name,
					});
					continue;
				}
			}
			visit(child_nodes(n));
		}
	};
	for (const fn of reach) visit(fn.statements);
	return loops.sort((a, b) => a.loop.start - b.loop.start);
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
function called_names(node: BaseNode | BaseNode[]): Call[] {
	const spawned = new Set<BaseNode>();
	const parents = new Map<BaseNode, BaseNode>();
	// `x !! <statement>` lowers to `const __r_N = x` and a match whose
	// early-exit branch holds the statement: does that statement leave?
	const fallback_exits = new Map<string, boolean>();
	// Names read in the body (not counting assignment targets): a check bound
	// to a name counts only if the name is looked at.
	const read_names = new Set<string>();
	const assigned = new Set<BaseNode>();
	walk_body(node, (n) => {
		const target = spawn_target(n);
		if (target) spawned.add(target);
		for (const c of child_nodes(n)) if (c) parents.set(c, n);
		if (n.node_type === "assign")
			assigned.add((n as unknown as { left_value: BaseNode }).left_value);
		if (n.node_type === "value" && !assigned.has(n)) read_names.add(String((n as ValueNode).value));
		if (n.node_type === "match" && (n as { from_early_exit?: boolean }).from_early_exit) {
			const subject = child_nodes(n)[0];
			if (subject?.node_type === "value") {
				fallback_exits.set(String((subject as ValueNode).value), early_exit_leaves(n));
			}
		}
	});
	const out: Call[] = [];
	walk_body(node, (n) => {
		if (spawned.has(n)) return;
		if (n.node_type === "func_call" || n.node_type === "access_func") {
			const call = n as unknown as { name: string; type?: { name?: string } };
			// The call expression: `target.f()` is the access around the access_func.
			let expr: BaseNode = n;
			const up = parents.get(n);
			if (n.node_type === "access_func" && up?.node_type === "access") expr = up;
			const target = expr === up ? (up as AccessNode).target : undefined;
			out.push({
				name: call.name,
				target: target?.node_type === "value" ? String((target as ValueNode).value) : undefined,
				type: call.type?.name || undefined,
				handled: result_handled(expr, parents.get(expr), fallback_exits, read_names),
			});
		}
	});
	return out;
}

/** Whether the result of `expr` (a call), used by `parent`, is acted on. */
function result_handled(
	expr: BaseNode,
	parent: BaseNode | undefined,
	fallback_exits: Map<string, boolean>,
	read_names: Set<string>,
): boolean {
	if (!parent) return true;
	if (parent.node_type === "declare") {
		const name = (parent as unknown as { name: string }).name;
		if (name.startsWith("_disc_")) return false;
		if (name.startsWith("__r_")) return fallback_exits.get(name) ?? true;
		// `const stop = Task.current_cancelled()` with `stop` never read
		// checks nothing.
		return read_names.has(name);
	}
	if (parent.node_type === "assign") {
		const target = (parent as unknown as { left_value: BaseNode }).left_value;
		if (target.node_type === "value") return read_names.has(String((target as ValueNode).value));
	}
	if (parent.node_type === "op") {
		const op = parent as unknown as { op: string; left_value?: BaseNode };
		if (op.op === "!!" && op.left_value === expr) return false;
	}
	return true;
}

/** The early-exit branch of a lowered `!! <statement>` leaves the loop. */
function early_exit_leaves(match: BaseNode): boolean {
	for (const branch of child_nodes(match)) {
		if (!(branch as { is_early_exit?: boolean })?.is_early_exit) continue;
		let leaves = false;
		walk_body(branch, (n) => {
			if (n.node_type === "break" || n.node_type === "return" || n.node_type === "panic") {
				leaves = true;
			}
		});
		return leaves;
	}
	return true;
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
