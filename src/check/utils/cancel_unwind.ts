import { is_scalar_type } from "../../built_in_types.ts";
import AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import BranchNode from "../../nodes/BranchNode.ts";
import clone_node from "../../nodes/clone_node.ts";
import type ForLoopNode from "../../nodes/ForLoopNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import IfElseNode from "../../nodes/IfElseNode.ts";
import type MatchNode from "../../nodes/MatchNode.ts";
import ReturnNode from "../../nodes/ReturnNode.ts";
import type SwitchNode from "../../nodes/SwitchNode.ts";
import type Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type WhileLoopNode from "../../nodes/WhileLoopNode.ts";
import parse from "../../parse.ts";

/**
 * Implicit cancellation unwind (docs/CANCEL_UNWIND.md): a cancelled task
 * stops at its next `while` iteration even if it never checks, and every
 * frame between there and the task's entry returns early, running its
 * `#destroy`s like any other `return`.
 *
 * Runs on the parsed tree before checking, so everything it inserts is
 * ordinary Nomen the checker and all three backends already handle:
 *
 *   while cond {                     while cond {
 *       body                  →          _cancel_tick += 1
 *   }                                    if (_cancel_tick & 1023) == 0 && Task.current_cancelled() {
 *                                            return <zero>
 *                                        }
 *                                        body
 *                                    }
 *
 *   const v = f(x)            →      const v = f(x)
 *                                    if Task.current_cancelled() { return <zero> }
 *
 * `Task.current_cancelled()` is one global load until the first
 * cancellation anywhere (`__nomen_cancels_pending`).
 *
 * Only user functions a spawn can reach are touched (`Thread(f(..))`,
 * `Coroutine(f(..))` and `spawn`, then their callees, by name — an
 * over-approximation that only adds checks). Of those, the ones that can
 * unwind are the ones with a `while` loop, and the ones that call one. A
 * function returns its zero value when it unwinds, so it qualifies only when
 * that zero is plain to spell before checking: no result, a scalar,
 * `string`, a nullable, or the same inside `out T ! E`. Generic functions,
 * methods of generic structs, `#init`/`#destroy`, arrow bodies, foreign
 * functions and lambdas are left cooperative.
 */
export default function lower_cancel_unwind(root: BaseNode): void {
	const fns: FunctionNode[] = [];
	collect_user_functions(root, fns, false);
	if (fns.length === 0) return;

	const roots = new Set<string>();
	for (const fn of fns) find_spawn_roots(fn.statements, roots);
	if (roots.size === 0) return;

	const by_name = new Map<string, FunctionNode[]>();
	for (const fn of fns) {
		const list = by_name.get(fn.name) ?? [];
		list.push(fn);
		by_name.set(fn.name, list);
	}

	// Reachable from a spawn.
	const reach = new Set<FunctionNode>();
	const queue: FunctionNode[] = [];
	for (const name of roots) for (const fn of by_name.get(name) ?? []) queue.push(fn);
	while (queue.length) {
		const fn = queue.pop()!;
		if (reach.has(fn)) continue;
		reach.add(fn);
		for (const name of called_names(fn.statements)) {
			for (const callee of by_name.get(name) ?? []) if (!reach.has(callee)) queue.push(callee);
		}
	}

	// May unwind: a `while` of its own, or a call to one that may.
	const unwinds = new Set<FunctionNode>();
	const names = new Set<string>();
	for (const fn of reach) {
		if (can_unwind(fn) && has_while(fn.statements)) {
			unwinds.add(fn);
			names.add(fn.name);
		}
	}
	for (let changed = true; changed;) {
		changed = false;
		for (const fn of reach) {
			if (unwinds.has(fn) || !can_unwind(fn)) continue;
			if (called_names(fn.statements).some((n) => names.has(n))) {
				unwinds.add(fn);
				names.add(fn.name);
				changed = true;
			}
		}
	}

	for (const fn of unwinds) {
		const exit = () => unwind_return(fn);
		instrument_list(fn.statements, names, exit);
		if (has_while(fn.statements)) fn.statements.unshift(tick_decl(fn));
	}
}

/** User functions and methods, outside generics; lambdas are not entered. */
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
		case "struct":
		case "class":
		case "extend": {
			if (n.is_library) return;
			const generic =
				in_generic || !!n.is_generic || ((n.type_params as unknown[] | undefined)?.length ?? 0) > 0;
			collect_user_functions(n.functions, out, generic);
			return;
		}
		case "func": {
			const fn = n as unknown as FunctionNode;
			if (fn.is_library || in_generic || fn.is_generic || fn.type_params.length) return;
			if (fn.is_foreign || fn.is_arrow_body || fn.has_body === false) return;
			if (fn.name.startsWith("#")) return;
			out.push(fn);
			return;
		}
		default:
			return;
	}
}

/** The function names a `Thread(f(..))` / `Coroutine(f(..))` / `spawn` starts. */
function find_spawn_roots(node: unknown, out: Set<string>): void {
	walk(node, (n) => {
		if (n.node_type === "func_call") {
			const call = n as unknown as { name: string; params: BaseNode[] };
			if ((call.name === "Thread" || call.name === "Coroutine") && call.params[0]) {
				const name = target_name(call.params[0]);
				if (name) out.add(name);
			}
		}
		if (n.node_type === "spawn") {
			const name = target_name((n as unknown as { call: BaseNode }).call);
			if (name) out.add(name);
		}
	});
}

function target_name(n: BaseNode): string | undefined {
	if (n.node_type === "func_call") return (n as unknown as { name: string }).name;
	if (n.node_type === "value") return String((n as ValueNode).value);
	if (n.node_type === "access") {
		const access = (n as AccessNode).access;
		if (access?.node_type === "access_func") return (access as AccessFunctionCallNode).name;
	}
	return undefined;
}

/**
 * Names called directly. The call a spawn wraps (`Thread(f(x))`,
 * `spawn f(x)`) runs in the new task, not here, so it doesn't count.
 */
function called_names(node: unknown): string[] {
	const spawned = new Set<BaseNode>();
	walk(node, (n) => {
		if (n.node_type === "func_call") {
			const call = n as unknown as { name: string; params: BaseNode[] };
			if ((call.name === "Thread" || call.name === "Coroutine") && call.params[0]) {
				spawned.add(spawn_target(call.params[0]));
			}
		}
		if (n.node_type === "spawn")
			spawned.add(spawn_target((n as unknown as { call: BaseNode }).call));
	});
	const out: string[] = [];
	walk(node, (n) => {
		if (spawned.has(n)) return;
		if (n.node_type === "func_call" || n.node_type === "access_func") {
			out.push((n as unknown as { name: string }).name);
		}
	});
	return out;
}

/** The call node a spawn argument names (`obj.work()` → its access_func). */
function spawn_target(n: BaseNode): BaseNode {
	if (n.node_type === "access") return (n as AccessNode).access ?? n;
	return n;
}

function has_while(node: unknown): boolean {
	let found = false;
	walk(node, (n) => {
		if (n.node_type === "while") found = true;
	});
	return found;
}

/** Visit every node below `node`, not entering nested functions (lambdas). */
function walk(node: unknown, visit: (n: BaseNode) => void): void {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const n of node) walk(n, visit);
		return;
	}
	const n = node as BaseNode & Record<string, unknown>;
	if (typeof n.node_type === "string") {
		if (n.node_type === "func") return;
		visit(n);
	}
	for (const key of Object.keys(n)) {
		if (key === "parent" || key === "scope" || key === "type" || key === "return_type") continue;
		const value = n[key];
		if (value && typeof value === "object") walk(value, visit);
	}
}

/** The value type a function returns (T of `out T ! E`), or undefined for none. */
function value_type(fn: FunctionNode): Type | undefined {
	const rt = fn.return_type;
	if (!rt?.name) return undefined;
	if (fn.returns_result) return fn.unit_result ? undefined : rt.type_args?.[0];
	return rt;
}

/** Whether the function's zero return is plain to spell before checking. */
function can_unwind(fn: FunctionNode): boolean {
	const t = value_type(fn);
	if (!t) return !fn.returns_result || !!fn.unit_result || !fn.return_type?.name;
	if (t.is_array || t.func_params) return false;
	if (t.is_nullable) return true;
	return t.name === "string" || is_scalar_type(t.name);
}

function unwind_return(fn: FunctionNode): ReturnNode {
	const start = fn.start;
	const t = value_type(fn);
	let value: BaseNode | null = null;
	if (t) {
		if (t.is_nullable) value = new ValueNode(start, "null");
		else if (t.name === "string") value = new ValueNode(start, '""');
		else if (t.name === "bool") value = new ValueNode(start, "false");
		else if (t.name === "char") value = new ValueNode(start, "'\\0'");
		else value = new ValueNode(start, "0");
		if (t.name !== "string" && !t.is_nullable) (value as ValueNode).type.name = t.name;
	}
	return new ReturnNode(start, value);
}

/** `if Task.current_cancelled() { return <zero> }` — the exact check after
 *  a call that may have unwound. */
function cancel_check(start: number, exit: () => ReturnNode): IfElseNode {
	const cond = new AccessNode(
		start,
		new ValueNode(start, "Task"),
		new AccessFunctionCallNode(start, "current_cancelled", undefined, [], false),
	);
	const ret = exit();
	ret.start = start;
	if (ret.value) ret.value.start = start;
	const check = new IfElseNode(start, cond, new BranchNode(start, [ret]));
	check.has_return = true;
	check.in_statement_position = true;
	return check;
}

/**
 * The loop checkpoint asks only every 1024th iteration — the query is a call,
 * and a back-edge must stay cheap (an increment, a mask and a branch):
 *
 *   _cancel_tick += 1
 *   if (_cancel_tick & 1023) == 0 && Task.current_cancelled() { return <zero> }
 *
 * `_cancel_tick` is declared once at the top of the function. Built from a
 * parsed template so the nodes are exactly the parser's.
 */
const TICK_TEMPLATE = `func __cancel_template = () {
	var _cancel_tick = 0
	_cancel_tick += 1
	if (_cancel_tick & 1023) == 0 && Task.current_cancelled() {
		return
	}
}
`;
let templates: BaseNode[] | undefined;

function template(index: number, at: BaseNode): BaseNode {
	if (!templates) {
		const parsed = parse(TICK_TEMPLATE);
		const fn = (parsed.root as unknown as { statements: BaseNode[] }).statements.find(
			(s) => s.node_type === "func",
		) as FunctionNode;
		templates = fn.statements;
	}
	const node = clone_node(templates[index]);
	restamp(node, at);
	return node;
}

/** Give a template's nodes the source position (and file) of `at`. */
function restamp(node: unknown, at: BaseNode): void {
	if (!node || typeof node !== "object") return;
	if (Array.isArray(node)) {
		for (const n of node) restamp(n, at);
		return;
	}
	const n = node as Record<string, unknown>;
	if (typeof n.node_type === "string") {
		n.start = at.start;
		const src = at as unknown as Record<string, unknown>;
		if (src.file_id !== undefined) n.file_id = src.file_id;
		if (src.namespace !== undefined) n.namespace = src.namespace;
	}
	for (const key of Object.keys(n)) {
		if (key === "parent" || key === "scope" || key === "type" || key === "return_type") continue;
		const value = n[key];
		if (value && typeof value === "object") restamp(value, at);
	}
}

function tick_decl(fn: FunctionNode): BaseNode {
	return template(0, fn);
}

function loop_checkpoint(at: BaseNode, exit: () => ReturnNode): BaseNode[] {
	const bump = template(1, at);
	const check = template(2, at) as IfElseNode;
	const ret = exit();
	ret.start = at.start;
	if (ret.value) ret.value.start = at.start;
	check.if_branch!.statements = [ret];
	return [bump, check];
}

function always_exits(n: BaseNode): boolean {
	return ["return", "break", "continue", "panic", "todo"].includes(n.node_type);
}

/**
 * Insert the checks into a statement list: a checkpoint at the head of each
 * `while` body, and a check after each statement that calls a function that
 * may unwind (never after a list's last statement: its enclosing statement,
 * or the loop's next checkpoint, takes over — and a function's tail is left
 * alone, so a value function still ends in its return).
 */
function instrument_list(stmts: BaseNode[], names: Set<string>, exit: () => ReturnNode): void {
	const calls_unwinder = (node: unknown) => called_names(node).some((n) => names.has(n));
	for (let i = 0; i < stmts.length; i++) {
		const s = stmts[i];
		const start = s.start;
		const head = (branch: BranchNode | undefined) => {
			if (branch) branch.statements.unshift(cancel_check(branch.start, exit));
		};
		switch (s.node_type) {
			case "while": {
				const w = s as WhileLoopNode;
				instrument_list(w.statements, names, exit);
				w.statements.unshift(...loop_checkpoint(s, exit));
				break;
			}
			case "for": {
				const f = s as ForLoopNode;
				instrument_list(f.statements, names, exit);
				if (calls_unwinder(f.statements)) f.statements.unshift(cancel_check(start, exit));
				break;
			}
			case "if": {
				const iff = s as IfElseNode;
				if (iff.if_branch) instrument_list(iff.if_branch.statements, names, exit);
				if (iff.else_branch) instrument_list(iff.else_branch.statements, names, exit);
				if (calls_unwinder(iff.condition)) {
					head(iff.if_branch);
					head(iff.else_branch);
				}
				break;
			}
			case "match": {
				const m = s as MatchNode;
				for (const c of m.cases) instrument_list(c.branch.statements, names, exit);
				if (m.else_branch) instrument_list(m.else_branch.statements, names, exit);
				if (calls_unwinder(m.value)) {
					for (const c of m.cases) head(c.branch);
					head(m.else_branch);
				}
				break;
			}
			case "switch": {
				const sw = s as SwitchNode;
				for (const c of sw.cases) instrument_list(c.branch.statements, names, exit);
				if (sw.else_branch) instrument_list(sw.else_branch.statements, names, exit);
				if (sw.cases.some((c) => calls_unwinder(c.condition))) {
					for (const c of sw.cases) head(c.branch);
					head(sw.else_branch);
				}
				break;
			}
			default: {
				const block = (s as unknown as { statements?: BaseNode[] }).statements;
				if (Array.isArray(block) && s.node_type !== "func") instrument_list(block, names, exit);
			}
		}
		if (i === stmts.length - 1 || always_exits(s)) continue;
		if (s.node_type === "func" || !calls_unwinder(s)) continue;
		stmts.splice(i + 1, 0, cancel_check(start, exit));
		i++;
	}
}
