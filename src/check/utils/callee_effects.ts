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
import { find_struct } from "./flow_bounds.ts";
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
	may_null: boolean;
	/** The fields a method that only grows them grows (`List.push`). */
	grows?: string[];
	/** The call that writes, for a write through its receiver or a `ref` argument. */
	by?: BaseNode;
	/** Under a lock: in a `with`, or after a call that takes one. */
	is_locked?: boolean;
	at?: Spot;
}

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
	return value?.is_global && value.declaration === "var" && !is_library_start(value.start, status)
		? value
		: undefined;
}

export function is_library_start(start: number | undefined, status: CheckStatus): boolean {
	const boundary = status.library_boundary;
	return boundary !== undefined && start !== undefined && start >= boundary;
}

/** Whether the program has a global that a call could change. */
export function has_mutable_globals(status: CheckStatus): boolean {
	return status.values.some(
		(v) => v.is_global && v.declaration === "var" && !is_library_start(v.start, status),
	);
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
			return status.structs.some((s) => s.name === name) ? ({ name } as Type) : undefined;
		}
		if (node.node_type !== "access") return undefined;
		if ((node as AccessNode).access.node_type !== "access_field") return undefined;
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
		const path = [target.place.global, ...target.place.path].join(".");
		const may_null = !!value && !never_null(value, status);
		(later ? out.later_writes : out.writes).push({
			path,
			may_null,
			grows,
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
				const is_class = !!type && !!status.structs.find((s) => s.name === type.name)?.is_class;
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
					callees: status.functions.filter((f) => f.name === value.value),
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
		const struct = status.structs.find((s) => s.name === call.name);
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
			: status.functions.filter((f) => f.name === call.name);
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
				? status.structs.find((s) => s.name === target_name)
				: undefined;
		const type = named_type ? ({ name: named_type.name } as Type) : type_of(access.target, scope);
		const owner = find_struct(type, status);
		if (owner?.fields.some((f) => f.name === call.name && f.func_params)) {
			out.calls_unknown = true;
			setup.calls_held = true;
			return;
		}
		const methods = all_methods_named(call.name, type, status);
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
	const all = status.structs.flatMap((s) => s.functions.filter((f) => f.name === name));
	// An enum's methods are free functions.
	return [...all, ...status.functions.filter((f) => f.enum_method_of && f.method_name === name)];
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
	return name.startsWith("_string_") || status.structs.some((s) => s.name === name);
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
): GlobalWrite[] {
	let funcs = reachable(edges, status, now ? (e) => !!e.is_value : undefined);
	if (!now && (calls_unknown || [...funcs].some((f) => summary_of(f, status).calls_unknown))) {
		funcs = new Set(user_functions(status));
	}
	const out: GlobalWrite[] = [];
	for (const func of funcs) {
		const { writes, later_writes } = summary_of(func, status);
		out.push(...writes, ...(now ? [] : later_writes));
	}
	return out;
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
	const is_trait = !!receiver && status.traits.some((t) => t.name === receiver.name);
	if (!is_trait && (func.has_body || func.is_library)) return { callees: [func], unknown: false };
	if (!is_trait) return { callees: [], unknown: !func.is_foreign };
	const callees = status.structs.flatMap((s) => s.functions.filter((f) => f.name === func.name));
	return { callees, unknown: false };
}

export interface CallWrites {
	/** What the functions it reaches write. */
	writes: GlobalWrite[];
	/** What other tasks may write while it waits. */
	meanwhile: GlobalWrite[];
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
	const out: GlobalWrite[] = [];
	if (!now) {
		for (const arg of args) {
			if (arg.node_type === "func") {
				const lambda = summarize([arg], visible_locals(status), status);
				out.push(...lambda.later_writes);
				edges.push(...lambda.edges);
				calls_unknown ||= lambda.calls_unknown;
				waits ||= meanwhile.length > 0 && waits_later(lambda, status);
			} else if (arg.node_type === "value") {
				const { value } = arg as ValueNode;
				const local = status.values.findLast((v) => v.name === value);
				if (local?.func_params) calls_unknown = true;
				if (!local) edges.push({ callees: named_function(value, status), args: [], start: 0 });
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
	return status.functions.filter((f) => f.name === name && is_user(f));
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
		writes: [...later_writes, ...writes_of(edges, calls_unknown, status)],
		meanwhile: waits ? meanwhile : [],
	};
}

interface TaskWrites {
	/** What the program's tasks write. */
	by_tasks: GlobalWrite[];
	/** What the code that starts them writes while they may be running. */
	by_starters: GlobalWrite[];
	/** The functions that run in a task. */
	in_tasks: Set<FunctionNode>;
}

const task_writes = new WeakMap<object, TaskWrites>();

/**
 * What other tasks may write while the function being checked waits. Setting a
 * global up before any task starts doesn't count.
 */
export function writes_meanwhile(status: CheckStatus): GlobalWrite[] {
	const root = status.stack[0];
	let found = task_writes.get(root);
	if (!found) task_writes.set(root, (found = find_task_writes(root, status)));
	const { by_tasks, by_starters, in_tasks } = found;
	const func = status.current_function;
	// Code outside any task is what starts them, and it is the one waiting.
	const is_outside =
		!func || (!func.is_closure && user_functions(status).includes(func) && !in_tasks.has(func));
	return is_outside ? by_tasks : [...by_tasks, ...by_starters];
}

function find_task_writes(root: BaseNode, status: CheckStatus): TaskWrites {
	const funcs = user_functions(status);
	const top = top_summaries.get(root);
	const by_tasks: GlobalWrite[] = [];
	const by_starters: GlobalWrite[] = [];
	const in_tasks = new Set<FunctionNode>();
	const summaries = [...funcs.map((f) => summary_of(f, status)), ...(top ? [top] : [])];
	/** What `from` writes, itself or through a call, at a spot that `when` allows. */
	const add_writes = (from: Summary, when: (at: Spot) => boolean): void => {
		const edges = from.edges.filter((e) => when(e.at!));
		by_starters.push(
			...[...from.writes, ...from.later_writes].filter((w) => when(w.at!)),
			...writes_of(edges, from.calls_unknown, status),
		);
	};
	let outlives = false;
	for (const summary of summaries) {
		for (const task of summary.tasks) {
			by_tasks.push(...task.writes, ...writes_of(task.edges, false, status));
			for (const f of reachable(task.edges, status)) in_tasks.add(f);
			const { block } = task;
			if (block && !task.is_detached) {
				add_writes(summary, (at) => at.blocks.includes(block) && at.start > task.at.first);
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
			add_writes(from, (at) => at.start >= first);
		}
	}
	return { by_tasks, by_starters, in_tasks };
}

const top_summaries = new WeakMap<object, Summary>();
const everywhere = new WeakMap<object, GlobalWrite[]>();
const in_destructors = new WeakMap<object, GlobalWrite[]>();

function once(
	cache: WeakMap<object, GlobalWrite[]>,
	status: CheckStatus,
	find: () => GlobalWrite[],
): GlobalWrite[] {
	const key = status.stack[0];
	let writes = cache.get(key);
	if (!writes) cache.set(key, (writes = find()));
	return writes;
}

/** Every write of a global in the program, outside its declaration. */
export function writes_anywhere(status: CheckStatus): GlobalWrite[] {
	return once(everywhere, status, () => {
		const funcs = user_functions(status).map((f) => summary_of(f, status));
		return [...funcs.flatMap((f) => [...f.writes, ...f.later_writes]), ...writes_at_top(status, 0)];
	});
}

/** The writes of the statements outside any function, from `start` on. */
export function writes_at_top(status: CheckStatus, start: number): GlobalWrite[] {
	const nodes = top_statements(status, start);
	const { writes, later_writes, edges, calls_unknown } = summarize(nodes, new Map(), status, true);
	return [...writes, ...later_writes, ...writes_of(edges, calls_unknown, status)];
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
export function destructor_writes(status: CheckStatus): GlobalWrite[] {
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
