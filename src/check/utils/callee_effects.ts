import { structs_named } from "../../build_common/structs_named.ts";
import built_in_types from "../../built_in_types.ts";
import type AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type AssignmentNode from "../../nodes/AssignmentNode.ts";
import type AsyncBlockNode from "../../nodes/AsyncBlockNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type ForLoopNode from "../../nodes/ForLoopNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type GroupedNode from "../../nodes/GroupedNode.ts";
import type IndexNode from "../../nodes/IndexNode.ts";
import type MatchNode from "../../nodes/MatchNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import type SpawnNode from "../../nodes/SpawnNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type { WithInfo } from "../../parse/parse_with.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";
import { find_struct } from "./flow_bounds.ts";
import { functions_named } from "./functions_named.ts";
import { library_waits } from "./library_waits.ts";
import { grown_fields } from "./loop_facts.ts";
import is_spawnable_construction from "./spawnable.ts";

/**
 * What a call may do beyond its signature: the globals it may write, the
 * locks it takes and the `view` fields it reads, through every function it
 * calls. Each user function's body is read once, before it is checked, into a
 * summary; a call's effects are the union over the functions it can reach.
 *
 * Library functions can't name a program's globals, so they add nothing of
 * their own; a function value handed to one counts as called.
 */

/** A place in the terms of one function: a parameter's, or a global's. */
export interface Place {
	/** The parameter's index, for a place rooted at one. */
	param?: number;
	/** The global's name, for a place rooted at one. */
	global?: string;
	/** Fields from the root. */
	path: string[];
}

export interface GlobalWrite {
	/** `names`, or `state.items` for a field of a global. */
	path: string;
	/** `path` in two parts: the global, and the fields. */
	global: string;
	fields: string[];
	may_null: boolean;
	/** The fields a method that only grows them grows (`List.push`). */
	grows?: string[];
	/** The same for every write that changes the same thing. */
	key: string;
	/** The call that writes, for a write through its receiver or a `ref` argument. */
	by?: BaseNode;
	/** Under a lock: in a `with`, or after a call that takes one. */
	is_locked?: boolean;
	at?: Spot;
}

/** Writes by the name of the global, each once. */
export type GlobalWrites = Map<string, GlobalWrite[]>;

/** Where something happens in its function. */
interface Spot {
	start: number;
	/** The start of the outermost loop around it, which may have run it before. */
	first: number;
	/** The `async` blocks around it. */
	blocks: BaseNode[];
}

/** A `Thread(…)` or `Coroutine(…)` a function makes. */
export interface TaskMade {
	start: number;
	/** The globals it writes itself, and the functions it runs. */
	writes: GlobalWrite[];
	edges: CallEdge[];
	/** The `async` block it is made in, if any. */
	block?: BaseNode;
	at: Spot;
	is_detached: boolean;
	/** The nodes around it, outermost first. */
	stack: BaseNode[];
	/** Counts tasks made and waited for, to order one against another. */
	made_at: number;
	/** When it is waited for, and the nodes around that. */
	waited_at?: number;
	waited_in?: BaseNode[];
}

export interface Touch extends Place {
	/** Where it happens; for one in a callee, where that is called. */
	start: number;
	/** The callee it happens in. */
	via?: string;
}

interface CallEdge {
	callees: FunctionNode[];
	/** The caller's places for the callee's parameters. */
	args: (Place | undefined)[];
	start: number;
	/** Not a call: a function value, which something may call later. */
	is_value?: boolean;
	/** Run by a task this function waits for: one it starts in an `async` block. */
	is_awaited?: boolean;
	/** Made under a lock (see GlobalWrite). */
	is_locked?: boolean;
	/** Run by a task, not by this function. */
	in_task?: boolean;
	at?: Spot;
}

interface Summary {
	writes: GlobalWrite[];
	/** Writes inside a lambda, which may run later or not at all. */
	later_writes: GlobalWrite[];
	locks: Touch[];
	view_reads: Touch[];
	edges: CallEdge[];
	tasks: TaskMade[];
	/** Calls through a function value: it may be any function. */
	calls_unknown: boolean;
	/** It waits for tasks itself, letting others run: directly, or in a lambda. */
	waits: boolean;
	later_waits: boolean;
	/** The library functions it calls, which may wait too. */
	library: FunctionNode[];
	later_library: FunctionNode[];
	setup: SetupEffects;
}

/** What matters to a global that isn't set yet (global_setup.ts). */
export interface SetupEffects {
	/** The program's globals it names, and those a lambda in it does. */
	uses: string[];
	later_uses: string[];
	/** The program's structs it makes. */
	makes: string[];
	/** The functions and lambdas it gives to calls that run them, and the ones
	 *  that are only kept. */
	run: FunctionNode[];
	kept: FunctionNode[];
	/** Calls a function that is held in a variable or a field. */
	calls_held: boolean;
	calls_library: boolean;
}

/** What a name in scope stands for. */
interface Local {
	place?: Place;
	type?: Type;
	/** A `ref` or a class handle: a change through it changes `place`. */
	aliases?: boolean;
}

const summaries = new WeakMap<FunctionNode, Summary>();
const LOCKING = new Set(["lock", "try_lock"]);

/** The program's mutable globals, by name. Undefined for a shadowed name. */
export function mutable_global(name: string, status: CheckStatus) {
	const value = status.values.findLast((v) => v.name === name);
	return value && is_mutable_global(value, status) ? value : undefined;
}

export function is_mutable_global(value: StackValue, status: CheckStatus): boolean {
	return !!value.is_global && value.declaration === "var" && !is_library_start(value.start, status);
}

export function is_library_start(start: number | undefined, status: CheckStatus): boolean {
	const boundary = status.library_boundary;
	return boundary !== undefined && start !== undefined && start >= boundary;
}

/** Whether the program has a global that a call could change. */
export function has_mutable_globals(status: CheckStatus): boolean {
	return status.values.some((v) => is_mutable_global(v, status));
}

/** Read every function's body as written, before any of them is checked. */
export function summarize_functions(status: CheckStatus): void {
	for (const func of user_functions(status)) summary_of(func, status);
	const root = status.stack[0];
	if (root) top_summaries.set(root, summarize(top_statements(status, 0), new Map(), status, true));
}

/**
 * The same for one function. A function or type declared inside another
 * function isn't listed yet when the program's are read.
 */
export function summarize_function(func: FunctionNode, status: CheckStatus): void {
	if (is_user(func)) summary_of(func, status);
}

function user_functions(status: CheckStatus): FunctionNode[] {
	return [...status.functions, ...status.structs.flatMap((s) => s.functions)].filter(is_user);
}

/** Whether `user_functions` has `func`. */
function is_user_function(func: FunctionNode, status: CheckStatus): boolean {
	return (
		is_user(func) &&
		(functions_named(status, func.name).includes(func) ||
			status.structs.some((s) => s.functions.includes(func)))
	);
}

function is_user(func: FunctionNode): boolean {
	return !func.is_library && !func.is_foreign;
}

function summary_of(func: FunctionNode, status: CheckStatus): Summary {
	let summary = summaries.get(func);
	if (!summary) {
		const scope = new Map<string, Local>();
		const owner = status.structs.find((s) => s.functions.includes(func));
		func.params.forEach((p, i) => {
			const type = p.is_self_param && owner ? ({ name: owner.name } as Type) : p.type;
			scope.set(p.name, { place: { param: i, path: [] }, type, aliases: true });
		});
		summary = summarize(func.statements ?? [], scope, status);
		summaries.set(func, summary);
	}
	return summary;
}

function summarize(
	nodes: BaseNode[],
	outer: Map<string, Local>,
	status: CheckStatus,
	/** `nodes` are the program's own statements: they declare globals. */
	at_top = false,
): Summary {
	const out: Summary = {
		writes: [],
		later_writes: [],
		locks: [],
		view_reads: [],
		edges: [],
		tasks: [],
		calls_unknown: false,
		waits: false,
		later_waits: false,
		library: [],
		later_library: [],
		setup: {
			uses: [],
			later_uses: [],
			makes: [],
			run: [],
			kept: [],
			calls_held: false,
			calls_library: false,
		},
	};
	const { setup } = out;
	const use_global = (name: string): void => {
		if (program_global(name, status)) (later ? setup.later_uses : setup.uses).push(name);
	};
	const top_scope = new Map(outer);
	/** How many lambdas deep the walk is. */
	let later = 0;
	/** Inside an `async` block, which waits for the tasks it starts. */
	let in_async = false;
	/** The code being walked runs in such a task. */
	let awaited = false;
	/** The `Thread(…)` a `.start()` starts, and a lambda that is what it runs. */
	let started: BaseNode | undefined;
	let detached: BaseNode | undefined;
	let task_body: BaseNode | undefined;
	/** How many tasks deep the walk is. */
	let task_depth = 0;
	/** The code being walked holds a lock. */
	let is_locked = false;
	/** The `async` block around the walk, and every node around it. */
	let block: BaseNode | undefined;
	const stack: BaseNode[] = [];
	let clock = 0;
	/** The tasks a variable holds: `const t = Thread(…).start()`. */
	const held = new Map<string, TaskMade[]>();

	const spot = (start: number): Spot => ({
		start,
		first: stack.find((n) => n.node_type === "for" || n.node_type === "while")?.start ?? start,
		blocks: stack.filter((n) => n.node_type === "async_block"),
	});

	const wait = (): void => {
		if (task_depth) return;
		if (later) out.later_waits = true;
		else out.waits = true;
	};

	const add_library = (callees: FunctionNode[]): void => {
		if (task_depth) return;
		(later ? out.later_library : out.library).push(...callees.filter((f) => f.is_library));
	};

	const place_of = (node: BaseNode | undefined, scope: Map<string, Local>): Place | undefined => {
		if (!node) return undefined;
		if (node.node_type === "grouped") return place_of((node as GroupedNode).value, scope);
		if (node.node_type === "value") {
			const name = (node as ValueNode).value;
			const local = scope.get(name);
			if (local) return local.place;
			return program_global(name, status) ? { global: name, path: [] } : undefined;
		}
		if (node.node_type !== "access") return undefined;
		const { target, access } = node as AccessNode;
		if (access.node_type !== "access_field") return undefined;
		const base = place_of(target, scope);
		return base && { ...base, path: [...base.path, (access as AccessFieldNode).name] };
	};

	const type_of = (node: BaseNode | undefined, scope: Map<string, Local>): Type | undefined => {
		if (!node) return undefined;
		if (node.node_type === "grouped") return type_of((node as GroupedNode).value, scope);
		if (node.node_type === "value") {
			const name = (node as ValueNode).value;
			const local = scope.get(name);
			if (local) return local.type;
			const decl = program_global(name, status);
			return decl && (decl.type?.name ? decl.type : type_of(decl.value, new Map()));
		}
		if (node.node_type === "func_call") {
			const { name } = node as FunctionCallNode;
			return structs_named(status.structs, name).length > 0 ? ({ name } as Type) : undefined;
		}
		if (node.node_type !== "access") return undefined;
		const { target, access } = node as AccessNode;
		if (access.node_type === "access_func") {
			return returned_type(type_of(target, scope), access.name, status);
		}
		if (access.node_type !== "access_field") return undefined;
		return field_of(node as AccessNode, scope)?.type;
	};

	const field_of = (node: AccessNode, scope: Map<string, Local>): DeclarationNode | undefined => {
		const owner = find_struct(type_of(node.target, scope), status);
		return owner?.fields.find((f) => f.name === node.access.name);
	};

	/** The storage a target is part of: `names` for `names.at(0).x`. */
	const storage_of = (
		node: BaseNode,
		scope: Map<string, Local>,
	): { place: Place; name?: string } | undefined => {
		const place = place_of(node, scope);
		if (place) {
			return { place, name: node.node_type === "value" ? (node as ValueNode).value : undefined };
		}
		if (node.node_type === "access") return storage_of((node as AccessNode).target, scope);
		if (node.node_type === "index") return storage_of((node as IndexNode).target, scope);
		if (node.node_type === "grouped") return storage_of((node as GroupedNode).value, scope);
		return undefined;
	};

	const write = (
		node: BaseNode,
		scope: Map<string, Local>,
		value?: BaseNode,
		grows?: string[],
		by?: BaseNode,
	): void => {
		const target = storage_of(node, scope);
		if (target?.place.global === undefined) return;
		// Assigning a local that only holds a copy.
		if (target.name && scope.has(target.name) && !scope.get(target.name)!.aliases) return;
		const { global, path: fields } = target.place;
		const path = [global, ...fields].join(".");
		const may_null = !!value && !never_null(value, status);
		(later ? out.later_writes : out.writes).push({
			path,
			global,
			fields,
			may_null,
			grows,
			key: `${path}|${may_null}|${grows ? grows.join(",") : "-"}`,
			by,
			is_locked,
			at: spot(node.start),
		});
	};

	const add_edge = (edge: CallEdge): void => {
		edge.callees = edge.callees.filter(is_user);
		edge.is_locked = is_locked;
		edge.in_task = task_depth > 0;
		edge.at = spot(edge.start);
		if (edge.callees.length)
			out.edges.push(later ? { ...edge, is_value: true, is_awaited: awaited } : edge);
	};

	const visit_all = (list: (BaseNode | undefined)[], scope: Map<string, Local>): void => {
		for (const node of list) if (node) visit(node, scope);
	};

	const visit = (node: BaseNode, scope: Map<string, Local>): void => {
		stack.push(node);
		visit_node(node, scope);
		stack.pop();
	};

	const visit_node = (node: BaseNode, scope: Map<string, Local>): void => {
		switch (node.node_type) {
			case "func": {
				// A lambda, or a nested function: its body belongs to this one,
				// since only this one can call it or hand it on.
				const func = node as FunctionNode;
				setup.kept.push(func);
				const inner = new Map(scope);
				for (const p of func.params) inner.set(p.name, { type: p.type });
				const before = [in_async, awaited, is_locked] as const;
				awaited &&= node === task_body;
				in_async = false;
				is_locked = false;
				later++;
				visit_all(func.statements, inner);
				later--;
				[in_async, awaited, is_locked] = before;
				return;
			}
			case "struct":
			case "trait":
			case "enum":
			case "extend":
				return;
			case "declare": {
				const decl = node as DeclarationNode;
				const made = out.tasks.length;
				if (decl.value) visit(decl.value, scope);
				held.set(decl.name, out.tasks.slice(made));
				const written = decl.type?.name ? decl.type : undefined;
				const type = written ?? type_of(decl.value, scope);
				const is_class = !!type && !!structs_named(status.structs, type.name).at(0)?.is_class;
				const source = decl.value && storage_of(decl.value, scope);
				const aliases = !!decl.is_ref_binding || is_class;
				if (at_top && scope === top_scope) return;
				scope.set(decl.name, {
					place: aliases ? source?.place : undefined,
					type,
					aliases,
				});
				return;
			}
			case "assign": {
				const assign = node as AssignmentNode;
				visit(assign.right_value, scope);
				if (assign.left_value.node_type !== "value") visit(assign.left_value, scope);
				else if (!scope.has((assign.left_value as ValueNode).value)) {
					use_global((assign.left_value as ValueNode).value);
				}
				write(assign.left_value, scope, assign.right_value);
				if (assign.swap) {
					visit(assign.swap, scope);
					write(assign.swap, scope);
				}
				return;
			}
			case "for": {
				const loop = node as ForLoopNode;
				visit(loop.list, scope);
				// (It receives until the channel is closed.)
				if (is_channel(type_of(loop.list, scope), status)) wait();
				const inner = new Map(scope);
				const source = storage_of(loop.list, scope)?.place;
				inner.set(loop.item.value, {
					place: loop.item_is_ref ? source : undefined,
					aliases: loop.item_is_ref,
				});
				for (const name of loop.pattern ?? []) inner.set(name.value, {});
				if (loop.index?.node_type === "value") inner.set((loop.index as ValueNode).value, {});
				visit_all(loop.statements, inner);
				visit_all([loop.update], inner);
				return;
			}
			case "match": {
				const match = node as MatchNode;
				visit(match.value, scope);
				for (const arm of match.cases) {
					const inner = new Map(scope);
					for (const name of arm.params ?? []) inner.set(name, {});
					visit_all([arm.guard, arm.branch], inner);
				}
				visit_all([match.else_branch], scope);
				return;
			}
			case "spawn": {
				in_task([(node as SpawnNode).call], scope, true);
				return;
			}
			case "async_block": {
				const async_block = node as AsyncBlockNode;
				wait();
				const before = [in_async, block] as const;
				visit_all([async_block.timeout], scope);
				in_async = true;
				block = node;
				visit_all(async_block.statements, new Map(scope));
				[in_async, block] = before;
				return;
			}
			case "func_call": {
				call_free(node as FunctionCallNode, scope);
				return;
			}
			case "access": {
				const access = node as AccessNode;
				if (access.access.node_type === "access_func") {
					call_method(access, access.access as AccessFunctionCallNode, scope);
					return;
				}
				if (is_view_field(field_of(access, scope))) {
					const place = place_of(node, scope);
					if (place?.param !== undefined) out.view_reads.push({ ...place, start: node.start });
				}
				visit(access.target, scope);
				return;
			}
			case "value": {
				const value = node as ValueNode;
				if (scope.has(value.value)) return;
				if (value.is_moved) write(value, scope);
				use_global(value.value);
				setup.kept.push(...named_function(value.value, status));
				add_edge({
					callees: functions_named(status, value.value),
					args: [],
					start: node.start,
					is_value: true,
				});
				return;
			}
			case "op": {
				const op = node as OperationNode;
				const method = OPERATOR_METHODS[op.op];
				if (method) {
					const type = type_of(op.left_value, scope);
					add_edge({
						callees: methods_named(method, type, status),
						args: [place_of(op.left_value, scope), place_of(op.right_value, scope)],
						start: node.start,
					});
				}
				break;
			}
			case "block": {
				const info = (node as { with_info?: WithInfo }).with_info;
				const hold = (node as unknown as { statements: DeclarationNode[] }).statements[0];
				if (info && hold?.value?.node_type === "access") {
					const place = place_of((hold.value as AccessNode).target, scope);
					if (place && (!later || awaited)) out.locks.push({ ...place, start: node.start });
				}
				if (info) {
					const before = is_locked;
					is_locked = true;
					visit_all(child_nodes(node), new Map(scope));
					is_locked = before;
					return;
				}
				break;
			}
		}
		// A block's names end with it.
		const inner = "statements" in node ? new Map(scope) : scope;
		visit_all(child_nodes(node), inner);
	};

	/** `Thread(work(n))` runs `work` in a task of its own. */
	const in_task = (nodes: BaseNode[], scope: Map<string, Local>, starts: boolean): void => {
		const before = [awaited, task_body] as const;
		awaited = starts && in_async && (!later || awaited);
		task_body = nodes[0];
		later++;
		task_depth++;
		visit_all(nodes, scope);
		task_depth--;
		later--;
		[awaited, task_body] = before;
	};

	/** A default that a call may leave to the callee. */
	const visit_defaults = (callees: FunctionNode[]): void => {
		for (const { params } of callees.filter(is_user)) {
			visit_all(
				params.map((p) => p.default_value),
				new Map(),
			);
		}
	};

	/** (What a caller gives for its parameter is counted where it is given.) */
	const is_param = (name: string, scope: Map<string, Local>): boolean =>
		scope.get(name)?.place?.param !== undefined;

	/** The functions among a call's arguments. */
	const hand_over = (
		args: BaseNode[],
		callees: FunctionNode[],
		scope: Map<string, Local>,
		runs_all = false,
	): void => {
		for (const [i, arg] of args.entries()) {
			const name = arg.node_type === "value" ? (arg as ValueNode).value : undefined;
			const given =
				arg.node_type === "func"
					? [arg as FunctionNode]
					: name && !scope.has(name)
						? named_function(name, status)
						: [];
			const runs =
				runs_all ||
				callees.some((f) => {
					const param = f.params[i + (f.params[0]?.is_self_param ? 1 : 0)];
					return !!param?.func_params && runs_param(f, param.name, status);
				});
			(runs ? setup.run : setup.kept).push(...given);
			if (runs && name && !given.length && !is_param(name, scope)) setup.calls_held = true;
		}
	};

	const make_task = (call: FunctionCallNode, scope: Map<string, Local>): void => {
		const before = [out.writes.length, out.later_writes.length, out.edges.length] as const;
		in_task(call.params, scope, call === started);
		const [body] = call.params;
		if (!body) return;
		// The arguments of `Thread(work(next()))` are evaluated here, not in the task.
		const runs = body.node_type === "access" ? (body as AccessNode).access : body;
		const is_lambda = body.node_type === "func";
		out.tasks.push({
			start: call.start,
			writes: [...out.writes.slice(before[0]), ...out.later_writes.slice(before[1])].filter(
				(w) => is_lambda || w.by === runs,
			),
			edges: out.edges
				.slice(before[2])
				.filter((e) => is_lambda || e.start === body.start || e.start === runs.start),
			block,
			at: spot(call.start),
			is_detached: call === detached,
			stack: stack.slice(),
			made_at: clock++,
		});
	};

	const call_free = (call: FunctionCallNode, scope: Map<string, Local>): void => {
		const struct = structs_named(status.structs, call.name).at(0);
		if (is_spawnable_construction(struct)) make_task(call, scope);
		else visit_all(call.params, scope);
		for (const i of call.ref_param_indices ?? []) {
			if (call.params[i]) write(call.params[i], scope, undefined, undefined, call);
		}
		const args = call.params.map((p) => place_of(p, scope));
		if (scope.has(call.name) || program_global(call.name, status)) {
			if (!is_param(call.name, scope)) setup.calls_held = true;
			use_global(call.name);
		}
		if (struct && !struct.is_library) {
			setup.makes.push(struct.name);
			visit_all(
				struct.fields.map((f) => f.value),
				new Map(),
			);
		}
		if (scope.has(call.name)) {
			// A function held in a parameter or variable.
			out.calls_unknown = true;
			return;
		}
		if (call.name.startsWith("_string_interpolate")) {
			setup.calls_library = true;
			add_edge({
				callees: methods_named("to_string", undefined, status),
				args: [],
				start: call.start,
			});
			return;
		}
		const callees = struct
			? struct.functions.filter((f) => f.name === "#init")
			: functions_named(status, call.name);
		if (!struct && !callees.some(is_user)) setup.calls_library = true;
		if (!is_spawnable_construction(struct)) add_library(callees);
		visit_defaults(callees);
		hand_over(call.params, callees, scope, is_spawnable_construction(struct));
		add_edge({
			callees: call.resolved_function ? [call.resolved_function] : callees,
			args: struct ? [undefined, ...args] : args,
			start: call.start,
		});
	};

	const call_method = (
		access: AccessNode,
		call: AccessFunctionCallNode,
		scope: Map<string, Local>,
	): void => {
		// `Thread(…).start()`, or a nursery's `pool.start(Thread(…))`.
		if (call.name === "start") started = call.params[0] ?? access.target;
		if (call.name === "detach") detached = access.target;
		const made = out.tasks.length;
		visit(access.target, scope);
		if (call.name === "wait" || call.name === "result") {
			const { target } = access;
			const named =
				target.node_type === "value" ? held.get((target as ValueNode).value) : undefined;
			for (const task of named ?? out.tasks.slice(made)) {
				task.waited_at ??= clock++;
				task.waited_in ??= stack.slice();
			}
		}
		visit_all(call.params, scope);
		for (const i of call.ref_param_indices ?? []) {
			if (call.params[i]) write(call.params[i], scope, undefined, undefined, call);
		}
		const target_name =
			access.target.node_type === "value" ? (access.target as ValueNode).value : undefined;
		const named_type =
			target_name && !scope.has(target_name)
				? structs_named(status.structs, target_name).at(0)
				: undefined;
		const type = named_type ? ({ name: named_type.name } as Type) : type_of(access.target, scope);
		const owner = find_struct(type, status);
		if (owner?.fields.some((f) => f.name === call.name && f.func_params)) {
			out.calls_unknown = true;
			setup.calls_held = true;
			return;
		}
		// A string or a number is only read: `to_string` isn't another type's.
		const is_plain = !!type && call.name === "to_string" && is_plain_type(type);
		const methods = is_plain ? [] : all_methods_named(call.name, type, status);
		if (!methods.some(is_user)) {
			setup.calls_library = true;
			// (`button.click()` calls what the button was given.)
			if (owner?.fields.some((f) => f.func_params)) setup.calls_held = true;
		}
		add_library(methods);
		hand_over(call.params, methods, scope);
		const mutators = methods.filter((f) => f.params[0]?.is_self_param && changes_self(f));
		if (mutators.length) {
			const grows = mutators.length === methods.length ? grown_fields(mutators) : [];
			write(access.target, scope, undefined, grows.length ? grows : undefined, call);
		}
		// Held from here on, as far as this can tell.
		if (LOCKING.has(call.name) && find_struct(type, status)?.name === "Mutex") is_locked = true;
		const args = call.params.map((p) => place_of(p, scope));
		visit_defaults(methods.filter(is_user));
		const is_static = !!named_type && !methods.some((f) => f.params[0]?.is_self_param);
		add_edge({
			callees: call.resolved_function ? [call.resolved_function] : methods,
			args: is_static ? args : [place_of(access.target, scope), ...args],
			start: access.start,
		});
	};

	visit_all(nodes, top_scope);
	return out;
}

function is_channel(type: Type | undefined, status: CheckStatus): boolean {
	const struct = find_struct(type, status) as StructNode | undefined;
	return !!struct?.is_library && (struct.generic_name ?? struct.name) === "Channel";
}

function is_plain_type(type: Type): boolean {
	return !type.is_array && built_in_types.includes(type.name);
}

/**
 * What the method `name` of a `receiver` returns, where that can be told
 * without checking the call. A box is what it holds.
 */
function returned_type(
	receiver: Type | undefined,
	name: string,
	status: CheckStatus,
): Type | undefined {
	if (!receiver || receiver.is_array) return undefined;
	const owner = find_struct(receiver, status) as StructNode | undefined;
	const methods = owner?.functions?.filter((f) => f.name === name) ?? [];
	const type = methods[0]?.return_type;
	const differs = (f: FunctionNode): boolean =>
		f.return_type.name !== type?.name || f.type_params.length > 0;
	if (!owner || !type?.name || methods.some(differs)) return undefined;
	const bound = (t: Type): Type | undefined => {
		const i = t.is_array ? -1 : (owner.type_params ?? []).indexOf(t.name);
		if (i >= 0) return receiver.type_args?.[i];
		if (t.name === "Box" && t.type_args?.length === 1) return bound(t.type_args[0]);
		// Only a type that names no parameter is the same for every receiver.
		return t.type_args?.length || t.is_array ? undefined : t;
	};
	return bound(type);
}

/** Whether `func` may call the function it is given as `name`, rather than keep it. */
function runs_param(
	func: FunctionNode,
	name: string,
	status: CheckStatus,
	seen: FunctionNode[] = [],
): boolean {
	if (seen.includes(func)) return false;
	const inner = [...seen, func];
	const visit = (node: BaseNode): boolean => {
		if (node.node_type === "func_call" && (node as FunctionCallNode).name === name) return true;
		if (node.node_type === "func_call" || node.node_type === "access_func") {
			const call = node as FunctionCallNode;
			const i = call.params.findIndex(
				(p) => p.node_type === "value" && (p as ValueNode).value === name,
			);
			const callees =
				i < 0 ? [] : [...status.functions, ...status.structs.flatMap((s) => s.functions)];
			for (const f of callees) {
				if (f.name !== call.name) continue;
				const param = f.params[i + (f.params[0]?.is_self_param ? 1 : 0)];
				if (param?.func_params && runs_param(f, param.name, status, inner)) return true;
			}
		}
		return child_nodes(node).some(visit);
	};
	return (func.statements ?? []).some(visit);
}

function changes_self(func: FunctionNode): boolean {
	const self = func.params[0];
	return !!(self.is_ref || self.type?.is_ref || self.is_moved || self.declaration === "var");
}

const global_decls = new WeakMap<object, Map<string, DeclarationNode>>();

/** The program's own global `name`, which may not have been checked yet. */
function program_global(name: string, status: CheckStatus): DeclarationNode | undefined {
	const root = status.stack[0] as { statements?: BaseNode[] };
	let decls = global_decls.get(root);
	if (!decls) {
		decls = new Map();
		for (const node of root.statements ?? []) {
			if (node.node_type !== "declare" || is_library_start(node.start, status)) continue;
			decls.set((node as DeclarationNode).name, node as DeclarationNode);
		}
		global_decls.set(root, decls);
	}
	return decls.get(name);
}

function is_view_field(field: DeclarationNode | undefined): boolean {
	return !!field?.type.is_view || (field?.declaration as string) === "view";
}

const OPERATOR_METHODS: Record<string, string> = {
	"+": "add",
	"-": "sub",
	"*": "mul",
	"/": "div",
	"%": "mod",
	"==": "eq",
	"!=": "ne",
};

/**
 * The methods a call by this name can reach: the receiver's own when its type
 * is known, else every type's (a trait's method is any implementation's).
 */
function all_methods_named(
	name: string,
	type: Type | undefined,
	status: CheckStatus,
): FunctionNode[] {
	const owner = find_struct(type, status) as StructNode | undefined;
	const own = owner?.functions?.filter((f) => f.name === name);
	if (own?.length) return own;
	return seen_functions(status).methods.get(name) ?? [];
}

function methods_named(name: string, type: Type | undefined, status: CheckStatus) {
	return all_methods_named(name, type, status).filter((f) => is_user(f) && !f.is_derived);
}

function never_null(value: BaseNode, status: CheckStatus): boolean {
	if (value.node_type === "value") {
		return /^(["'\d-]|true$|false$)/.test(String((value as ValueNode).value));
	}
	if (value.node_type === "op") return true;
	if (value.node_type !== "func_call") return false;
	const { name } = value as FunctionCallNode;
	return name.startsWith("_string_") || structs_named(status.structs, name).length > 0;
}

/** Add `more` to the writes of the global `name`. */
function add_writes(writes: GlobalWrites, name: string, more: GlobalWrite[]): void {
	const known = writes.get(name);
	if (!known) {
		writes.set(name, more);
	} else if (known !== more) {
		const added = more.filter((w) => !known.some((k) => k.key === w.key));
		// A new list: other maps may hold the old one.
		if (added.length) writes.set(name, [...known, ...added]);
	}
}

function add_all_writes(writes: GlobalWrites, more: GlobalWrites): void {
	for (const [name, list] of more) add_writes(writes, name, list);
}

function add_each_write(writes: GlobalWrites, more: GlobalWrite[]): void {
	for (const w of more) add_writes(writes, w.global, [w]);
}

/** A list of writes by the global they change; none for an empty list. */
function by_global(...lists: GlobalWrite[][]): GlobalWrites[] {
	const writes: GlobalWrites = new Map();
	for (const list of lists) add_each_write(writes, list);
	return writes.size ? [writes] : [];
}

/** What the program's functions are and do, as far as they have been met. */
interface SeenFunctions {
	/** How long the lists of functions and types were at their longest. */
	functions: number;
	structs: number;
	seen: WeakSet<BaseNode>;
	/** Every type's methods, by name. An enum's are free functions. */
	methods: Map<string, FunctionNode[]>;
	/** The user's functions whose writes aren't in `writes` yet. */
	unread: FunctionNode[];
	/** What any of them may write. */
	writes: GlobalWrites;
}

const seen_in = new WeakMap<object, SeenFunctions>();

function seen_functions(status: CheckStatus): SeenFunctions {
	const root = status.stack[0];
	let found = seen_in.get(root);
	if (!found) {
		found = {
			functions: 0,
			structs: 0,
			seen: new WeakSet(),
			methods: new Map(),
			unread: [],
			writes: new Map(),
		};
		seen_in.set(root, found);
	}
	const { functions, structs } = status;
	const { seen, methods, unread } = found;
	const is_known = (list: BaseNode[], most: number): boolean =>
		!list.length || (list.length <= most && seen.has(list.at(-1)!));
	const add_method = (name: string, func: FunctionNode): void => {
		const list = methods.get(name);
		if (list) list.push(func);
		else methods.set(name, [func]);
	};
	if (!is_known(functions, found.functions)) {
		for (const func of functions) {
			if (seen.has(func)) continue;
			seen.add(func);
			if (func.enum_method_of && func.method_name) add_method(func.method_name, func);
			if (is_user(func)) unread.push(func);
		}
		found.functions = Math.max(found.functions, functions.length);
	}
	if (!is_known(structs, found.structs)) {
		for (const struct of structs) {
			if (seen.has(struct)) continue;
			seen.add(struct);
			for (const func of struct.functions) {
				add_method(func.name, func);
				if (is_user(func)) unread.push(func);
			}
		}
		found.structs = Math.max(found.structs, structs.length);
	}
	return found;
}

/** What any function may write: a call through a function value could be to any. */
function writes_of_all(status: CheckStatus): GlobalWrites {
	const { unread, writes } = seen_functions(status);
	for (const func of unread.splice(0)) {
		const summary = summary_of(func, status);
		add_each_write(writes, summary.writes);
		add_each_write(writes, summary.later_writes);
	}
	return writes;
}

/** What a function and every function it can reach do. */
interface Reach {
	writes: GlobalWrites;
	calls_unknown: boolean;
}

/** By calls and by function values, and only by calling. */
const reached = new WeakMap<FunctionNode, Reach>();
const reached_now = new WeakMap<FunctionNode, Reach>();

function callees_of(func: FunctionNode, status: CheckStatus, now: boolean): FunctionNode[] {
	const { edges } = summary_of(func, status);
	return edges.filter((e) => !now || !e.is_value).flatMap((e) => e.callees);
}

interface OpenCall {
	func: FunctionNode;
	callees: FunctionNode[];
	next: number;
}

/**
 * Functions that can all reach each other do the same, so each such group is
 * worked out once, after the groups it calls (Tarjan's algorithm).
 */
function reach_of(from: FunctionNode, status: CheckStatus, now: boolean): Reach {
	const cache = now ? reached_now : reached;
	const known = cache.get(from);
	if (known) return known;
	const order = new Map<FunctionNode, number>();
	/** The earliest function still open that each one can reach. */
	const lowest = new Map<FunctionNode, number>();
	const group: FunctionNode[] = [];
	const open: OpenCall[] = [];
	const enter = (func: FunctionNode): void => {
		lowest.set(func, order.size);
		order.set(func, order.size);
		group.push(func);
		open.push({ func, callees: callees_of(func, status, now), next: 0 });
	};
	enter(from);
	while (open.length) {
		const at = open.at(-1)!;
		if (at.next < at.callees.length) {
			const callee = at.callees[at.next];
			at.next++;
			if (cache.has(callee)) continue;
			if (!order.has(callee)) enter(callee);
			else lowest.set(at.func, Math.min(lowest.get(at.func)!, order.get(callee)!));
			continue;
		}
		open.pop();
		const low = lowest.get(at.func)!;
		const caller = open.at(-1);
		if (caller) lowest.set(caller.func, Math.min(lowest.get(caller.func)!, low));
		if (low !== order.get(at.func)) continue;
		const members = group.splice(group.lastIndexOf(at.func));
		const reach = reach_together(members, status, now);
		for (const member of members) cache.set(member, reach);
	}
	return cache.get(from)!;
}

function reach_together(members: FunctionNode[], status: CheckStatus, now: boolean): Reach {
	const cache = now ? reached_now : reached;
	const reach: Reach = { writes: new Map(), calls_unknown: false };
	const callees = new Set<Reach>();
	for (const func of members) {
		const summary = summary_of(func, status);
		add_each_write(reach.writes, summary.writes);
		if (!now) {
			add_each_write(reach.writes, summary.later_writes);
			if (summary.calls_unknown) reach.calls_unknown = true;
		}
		for (const callee of callees_of(func, status, now)) {
			const known = cache.get(callee);
			if (known) callees.add(known);
		}
	}
	for (const callee of callees) {
		add_all_writes(reach.writes, callee.writes);
		if (callee.calls_unknown) reach.calls_unknown = true;
	}
	return reach;
}

/** Every function reachable from `edges`, by calls and by function values. */
function reachable(
	edges: CallEdge[],
	status: CheckStatus,
	skip: (edge: CallEdge) => boolean = () => false,
): Set<FunctionNode> {
	const seen = new Set<FunctionNode>();
	const pending = [...edges];
	while (pending.length) {
		const edge = pending.pop()!;
		if (skip(edge)) continue;
		for (const callee of edge.callees) {
			if (seen.has(callee)) continue;
			seen.add(callee);
			pending.push(...summary_of(callee, status).edges);
		}
	}
	return seen;
}

/**
 * The globals that running `edges` may write. With `now`, only the writes a
 * call certainly reaches by calling: not those in a lambda or a function
 * value, which may run later.
 */
function writes_of(
	edges: CallEdge[],
	calls_unknown: boolean,
	status: CheckStatus,
	now = false,
): GlobalWrites[] {
	const reaches = new Set<Reach>();
	for (const edge of edges) {
		if (now && edge.is_value) continue;
		for (const callee of edge.callees) reaches.add(reach_of(callee, status, now));
	}
	const found = [...reaches];
	if (!now && (calls_unknown || found.some((r) => r.calls_unknown))) return [writes_of_all(status)];
	return found.map((r) => r.writes).filter((w) => w.size > 0);
}

/** Whether running `edges` may wait. `now` is as for `writes_of`. */
function waits_in(
	edges: CallEdge[],
	calls_unknown: boolean,
	status: CheckStatus,
	now = false,
): boolean {
	let funcs = reachable(edges, status, (e) => !!e.in_task || (now && !!e.is_value));
	if (!now && (calls_unknown || [...funcs].some((f) => summary_of(f, status).calls_unknown))) {
		funcs = new Set(user_functions(status));
	}
	return [...funcs].some((f) => {
		const summary = summary_of(f, status);
		return waits_itself(summary, status) || (!now && waits_later(summary, status));
	});
}

function waits_itself({ waits, library }: Summary, status: CheckStatus): boolean {
	return waits || library.some((f) => library_waits(f, status));
}

function waits_later({ later_waits, later_library }: Summary, status: CheckStatus): boolean {
	return later_waits || later_library.some((f) => library_waits(f, status));
}

/** The functions `func` stands for: a trait method is any implementation. */
function targets_of(func: FunctionNode, receiver: Type | undefined, status: CheckStatus) {
	const is_trait = receiver_is_trait(receiver, status);
	if (!is_trait && (func.has_body || func.is_library)) return { callees: [func], unknown: false };
	if (!is_trait) return { callees: [], unknown: !func.is_foreign };
	const callees = status.structs.flatMap((s) => s.functions.filter((f) => f.name === func.name));
	return { callees, unknown: false };
}

function receiver_is_trait(receiver: Type | undefined, status: CheckStatus): boolean {
	return !!receiver && status.traits.some((t) => t.name === receiver.name);
}

export interface CallWrites {
	/** What the functions it reaches write. */
	writes: GlobalWrites[];
	/** What other tasks may write while it waits. */
	meanwhile: GlobalWrites[];
}

/** What one checked call may write: through its callee and the function values it is given. */
export function call_writes(
	func: FunctionNode,
	args: BaseNode[],
	receiver: Type | undefined,
	status: CheckStatus,
	now = false,
): CallWrites {
	const { callees, unknown } = targets_of(func, receiver, status);
	const edges: CallEdge[] = [{ callees: callees.filter(is_user), args: [], start: 0 }];
	let calls_unknown = unknown;
	const meanwhile = writes_meanwhile(status);
	let waits = meanwhile.length > 0 && callees.some((f) => f.is_library && library_waits(f, status));
	const out: GlobalWrites[] = [];
	if (!now) {
		for (const arg of args) {
			if (arg.node_type === "func") {
				const lambda = summarize([arg], visible_locals(status), status);
				out.push(...by_global(lambda.later_writes));
				edges.push(...lambda.edges);
				calls_unknown ||= lambda.calls_unknown;
				waits ||= meanwhile.length > 0 && waits_later(lambda, status);
			} else if (arg.node_type === "value") {
				const { value } = arg as ValueNode;
				const local = status.values.findLast((v) => v.name === value);
				if (local?.func_params) calls_unknown = true;
				const named = local ? [] : named_function(value, status);
				if (named.length) edges.push({ callees: named, args: [], start: 0 });
			}
		}
	}
	waits ||= meanwhile.length > 0 && waits_in(edges, calls_unknown, status, now);
	return {
		writes: [...out, ...writes_of(edges, calls_unknown, status, now)],
		meanwhile: waits ? meanwhile : [],
	};
}

function named_function(name: string, status: CheckStatus): FunctionNode[] {
	return functions_named(status, name).filter(is_user);
}

function visible_locals(status: CheckStatus): Map<string, Local> {
	const scope = new Map<string, Local>();
	for (const v of status.values) {
		if (v.is_global) scope.delete(v.name);
		else scope.set(v.name, { type: v.type });
	}
	return scope;
}

/** What the calls written in `node` may write (not `node`'s own assignments). */
export function writes_of_calls_in(node: BaseNode, status: CheckStatus): CallWrites {
	const summary = summarize(
		node.node_type === "for" || node.node_type === "while" ? child_nodes(node) : [node],
		visible_locals(status),
		status,
	);
	const { edges, calls_unknown, later_writes } = summary;
	const meanwhile = writes_meanwhile(status);
	const waits =
		meanwhile.length > 0 &&
		(waits_itself(summary, status) ||
			waits_later(summary, status) ||
			waits_in(edges, calls_unknown, status));
	return {
		writes: [...by_global(later_writes), ...writes_of(edges, calls_unknown, status)],
		meanwhile: waits ? meanwhile : [],
	};
}

interface TaskWrites {
	/** What the program's tasks write. */
	by_tasks: GlobalWrites[];
	/** What the code that starts them writes while they may be running. */
	by_starters: GlobalWrites[];
	/** The functions that run in a task. */
	in_tasks: Set<FunctionNode>;
}

const task_writes = new WeakMap<object, TaskWrites>();

/**
 * What other tasks may write while the function being checked waits. Setting a
 * global up before any task starts doesn't count.
 */
export function writes_meanwhile(status: CheckStatus): GlobalWrites[] {
	const root = status.stack[0];
	let found = task_writes.get(root);
	if (!found) task_writes.set(root, (found = find_task_writes(root, status)));
	const { by_tasks, by_starters, in_tasks } = found;
	if (!by_starters.length) return by_tasks;
	const func = status.current_function;
	// Code outside any task is what starts them, and it is the one waiting.
	const is_outside =
		!func || (!func.is_closure && !in_tasks.has(func) && is_user_function(func, status));
	return is_outside ? by_tasks : [...by_tasks, ...by_starters];
}

function find_task_writes(root: BaseNode, status: CheckStatus): TaskWrites {
	const funcs = user_functions(status);
	const top = top_summaries.get(root);
	const by_tasks: GlobalWrites[] = [];
	const by_starters: GlobalWrites[] = [];
	const in_tasks = new Set<FunctionNode>();
	const summaries = [...funcs.map((f) => summary_of(f, status)), ...(top ? [top] : [])];
	/** What `from` writes, itself or through a call, at a spot that `when` allows. */
	const add_from = (from: Summary, when: (at: Spot) => boolean): void => {
		const edges = from.edges.filter((e) => when(e.at!));
		by_starters.push(
			...by_global(
				from.writes.filter((w) => when(w.at!)),
				from.later_writes.filter((w) => when(w.at!)),
			),
			...writes_of(edges, from.calls_unknown, status),
		);
	};
	let outlives = false;
	for (const summary of summaries) {
		for (const task of summary.tasks) {
			by_tasks.push(...by_global(task.writes), ...writes_of(task.edges, false, status));
			for (const f of reachable(task.edges, status)) in_tasks.add(f);
			const { block } = task;
			if (block && !task.is_detached) {
				add_from(summary, (at) => at.blocks.includes(block) && at.start > task.at.first);
			} else {
				outlives = true;
			}
		}
	}
	if ([...in_tasks].some((f) => summary_of(f, status).calls_unknown)) {
		for (const f of funcs) in_tasks.add(f);
		by_tasks.push(...writes_of([], true, status));
	}
	if (outlives) {
		// A task that no block waits for: anything `main` does after the first
		// place that may start one runs beside it.
		const main = funcs.find((f) => f.is_main_body) ?? funcs.find((f) => f.name === "main");
		const from = main && summary_of(main, status);
		if (!from || top?.tasks.length) by_starters.push(...writes_anywhere(status));
		else {
			const starts = (e: CallEdge): boolean =>
				[...reachable([e], status)].some((f) => summary_of(f, status).tasks.length > 0);
			const spots = [...from.tasks, ...from.edges.filter(starts)].map((x) => x.at!.first);
			const first = from.calls_unknown ? 0 : Math.min(...spots);
			add_from(from, (at) => at.start >= first);
		}
	}
	return { by_tasks, by_starters, in_tasks };
}

const top_summaries = new WeakMap<object, Summary>();
const everywhere = new WeakMap<object, GlobalWrites[]>();
const in_destructors = new WeakMap<object, GlobalWrites[]>();

function once(
	cache: WeakMap<object, GlobalWrites[]>,
	status: CheckStatus,
	find: () => GlobalWrites[],
): GlobalWrites[] {
	const key = status.stack[0];
	let writes = cache.get(key);
	if (!writes) cache.set(key, (writes = find()));
	return writes;
}

/** Every write of a global in the program, outside its declaration. */
export function writes_anywhere(status: CheckStatus): GlobalWrites[] {
	return once(everywhere, status, () => {
		return [new Map(writes_of_all(status)), ...writes_at_top(status, 0)];
	});
}

/** The writes of the statements outside any function, from `start` on. */
export function writes_at_top(status: CheckStatus, start: number): GlobalWrites[] {
	const nodes = top_statements(status, start);
	const { writes, later_writes, edges, calls_unknown } = summarize(nodes, new Map(), status, true);
	return [...by_global(writes, later_writes), ...writes_of(edges, calls_unknown, status)];
}

function top_statements(status: CheckStatus, start: number): BaseNode[] {
	const root = status.stack[0] as { statements?: BaseNode[] };
	return (root.statements ?? []).filter(
		(n) =>
			!["func", "struct", "extend", "trait", "enum"].includes(n.node_type) &&
			n.start >= start &&
			!is_library_start(n.start, status),
	);
}

/** What the program's own destructors write: they run without a call. */
export function destructor_writes(status: CheckStatus): GlobalWrites[] {
	return once(in_destructors, status, () => {
		const callees = user_functions(status).filter((f) => f.name === "#destroy" && !f.is_derived);
		return callees.length ? writes_of([{ callees, args: [], start: 0 }], false, status) : [];
	});
}

/** The tasks each function makes, and the program's own statements. */
export function tasks_made(root: BaseNode, status: CheckStatus): TaskMade[][] {
	const top = top_summaries.get(root);
	return [...user_functions(status).map((f) => summary_of(f, status)), ...(top ? [top] : [])].map(
		(s) => s.tasks,
	);
}

/** The globals a task writes with no lock held, by path. */
export function unlocked_writes(task: TaskMade, status: CheckStatus): Set<string> {
	const funcs = reachable(
		task.edges.filter((e) => !e.is_locked),
		status,
		(e) => !!e.is_locked,
	);
	const writes = [...funcs].flatMap((f) => {
		const { writes, later_writes } = summary_of(f, status);
		return [...writes, ...later_writes];
	});
	return new Set([...task.writes, ...writes].filter((w) => !w.is_locked).map((w) => w.path));
}

type TouchKind = "locks" | "view_reads";
const DEEPEST_PATH = 6;

/**
 * The places `func` touches, in its own terms, through every function it
 * calls: a callee's `jobs` is whatever the call passed for it.
 */
export function touches_of(func: FunctionNode, kind: TouchKind, status: CheckStatus): Touch[] {
	// Waiting for a task that takes a lock is taking it.
	const skip = (e: CallEdge) => !!e.is_value && !(kind === "locks" && e.is_awaited);
	const funcs = [func, ...reachable(summary_of(func, status).edges, status, skip)];
	const found = new Map(funcs.map((f) => [f, new Map<string, Touch>()]));
	const add = (into: FunctionNode, touch: Touch): boolean => {
		const key = `${touch.param ?? touch.global}.${touch.path.join(".")}`;
		if (touch.path.length > DEEPEST_PATH || found.get(into)!.has(key)) return false;
		found.get(into)!.set(key, touch);
		return true;
	};
	for (const f of funcs) for (const t of summary_of(f, status)[kind]) add(f, t);
	for (let changed = true; changed;) {
		changed = false;
		for (const f of funcs) {
			for (const edge of summary_of(f, status).edges) {
				if (skip(edge)) continue;
				for (const callee of edge.callees) {
					for (const touch of [...(found.get(callee)?.values() ?? [])]) {
						const here = in_caller(touch, edge.args);
						if (!here) continue;
						const at = { ...here, start: edge.start, via: callee.name };
						changed = add(f, at) || changed;
					}
				}
			}
		}
	}
	return [...found.get(func)!.values()];
}

/** A callee's place, as its caller names it. */
function in_caller(place: Place, args: (Place | undefined)[]): Place | undefined {
	if (place.param === undefined) return { global: place.global, path: place.path };
	const arg = args[place.param];
	return arg && { ...arg, path: [...arg.path, ...place.path] };
}

/** What running `nodes`, statements of the program itself, does to its globals. */
export function setup_effects(nodes: BaseNode[], status: CheckStatus) {
	const { setup, edges } = summarize(nodes, new Map(), status, true);
	return { ...setup, calls: calls_of(edges) };
}

/** The same for calling a function, or a lambda. */
export function setup_effects_of(func: FunctionNode, status: CheckStatus) {
	if (func.is_closure || !func.name) {
		// (Its own statements, which `summarize` would take for a lambda's.)
		const scope = new Map<string, Local>(func.params.map((p) => [p.name, { type: p.type }]));
		const { setup, edges } = summarize(func.statements ?? [], scope, status);
		return { ...setup, calls: calls_of(edges) };
	}
	const { setup, edges } = summary_of(func, status);
	return { ...setup, calls: calls_of(edges) };
}

function calls_of(edges: CallEdge[]): FunctionNode[] {
	return edges.filter((e) => !e.is_value).flatMap((e) => e.callees);
}
