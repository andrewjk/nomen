import add_error from "../../add_error.ts";
import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { invalidate_borrows_of, revert_hoisted_element_borrows } from "./borrow.ts";
import { edges_of } from "./borrow_edges.ts";
import {
	call_writes,
	destructor_writes,
	has_mutable_globals,
	mutable_global,
	touches_of,
	writes_anywhere,
	writes_at_top,
	writes_meanwhile,
	writes_of_calls_in,
	type GlobalWrite,
} from "./callee_effects.ts";
import {
	clear_bounds,
	forget_paths_under,
	forget_scalar_facts,
	grow_field,
	invalidate_token_facts,
} from "./flow_bounds.ts";
import { lent_places, place_of } from "./param_aliasing.ts";
import { enforce_not_iterated } from "./spawn_region.ts";
import { is_self_synchronised, types_on_path } from "./task_lends.ts";

/**
 * A global can change behind a function's back: any call may reach a function
 * that writes it. What is known of a global (bounds, null checks, divisors,
 * borrows into it) is dropped at each call that may write it, and a function
 * starts out knowing nothing of a global that something else writes. A call
 * that waits lets other tasks run, so it may change what any of them writes.
 */

function applies(status: CheckStatus): boolean {
	return !status.current_function?.is_library && has_mutable_globals(status);
}

/** Drop what is known of the globals `writes` may change. */
function forget_written(writes: GlobalWrite[], status: CheckStatus): void {
	for (const { path, may_null, grows } of writes) {
		const [name, ...fields] = path.split(".");
		const decl = mutable_global(name, status);
		if (!decl) continue;
		invalidate_borrows_of(status, name, fields.length ? [fields.join(".")] : undefined);
		revert_hoisted_element_borrows(status, name);
		if (grows) {
			const paths = grows.map((field) => `${path}.${field}`);
			forget_paths_under(path, status, true, paths);
			for (const field of paths) grow_field(field, status);
			continue;
		}
		forget_paths_under(path, status);
		decl.nonzero_exprs = undefined;
		if (fields.length) {
			if (may_null) status.null_paths = new Set(status.null_paths).add(path);
			continue;
		}
		forget_scalar_facts(name, status);
		clear_bounds(name, status);
		decl.range_lower = undefined;
		decl.range_upper = undefined;
		invalidate_token_facts(name, status);
		for (const v of status.values) {
			if (!v.disjoint_with?.has(name)) continue;
			v.disjoint_with = new Set([...v.disjoint_with].filter((other) => other !== name));
		}
		if (may_null && (decl.type?.is_nullable || decl.type?.is_nullable_array)) decl.is_null = true;
	}
}

/** The writes other tasks may make during a wait, but not to what guards itself. */
function unguarded(writes: GlobalWrite[], status: CheckStatus): GlobalWrite[] {
	return writes.filter(({ path }) => {
		const [name, ...fields] = path.split(".");
		const type = mutable_global(name, status)?.type;
		return (
			!!type && !types_on_path(type, fields, status).some((t) => is_self_synchronised(t, status))
		);
	});
}

/** The same for writes made during a wait, which a borrow's error then says. */
function forget_meanwhile(writes: GlobalWrite[], status: CheckStatus): void {
	const changed = unguarded(writes, status);
	if (!changed.length) return;
	const before = new Set(status.values.filter((v) => v.borrow_invalidated));
	forget_written(changed, status);
	for (const v of status.values) {
		if (v.borrow_invalidated && !before.has(v)) v.invalidated_in_wait = true;
	}
}

/** The end of an `async` block: it has waited for its tasks. */
export function forget_globals_after_wait(status: CheckStatus): void {
	if (applies(status)) forget_meanwhile(writes_meanwhile(status), status);
}

/** The start of a function's body: other functions may have run since. */
export function forget_globals_at_entry(func: FunctionNode, status: CheckStatus): void {
	if (func.is_library || !has_mutable_globals(status)) return;
	// `main` runs once, right after the program's own statements.
	const is_main = (func.name === "main" || func.is_main_body) && !func.is_closure;
	forget_written(is_main ? writes_at_top(status, func.start) : writes_anywhere(status), status);
}

/** The end of a call: the callee, or a function it was given, has run. */
export function forget_globals_after_call(
	func: FunctionNode,
	args: BaseNode[],
	receiver: Type | undefined,
	status: CheckStatus,
	start: number,
	/** The call is what a `Thread(…)` runs, so this function doesn't wait for it. */
	starts_task = false,
): void {
	if (!applies(status)) return;
	const { writes, meanwhile } = call_writes(func, args, receiver, status);
	for (const { path } of writes) {
		const [name, ...fields] = path.split(".");
		if (mutable_global(name, status)) enforce_not_iterated(name, status, start, fields);
	}
	if (!starts_task) {
		for (const { path } of unguarded(meanwhile, status)) {
			const [name, ...fields] = path.split(".");
			// (The error covers the loop's own item too.)
			if (enforce_not_iterated(name, status, start, fields, true)) return;
		}
		forget_meanwhile(meanwhile, status);
	}
	forget_written([...writes, ...destructor_writes(status)], status);
}

/** A block's end, or an assignment: a destructor may have run. */
export function forget_globals_after_destroy(status: CheckStatus): void {
	if (applies(status)) forget_written(destructor_writes(status), status);
}

/** Before a loop's body and after the loop: the calls in it may have run. */
export function forget_globals_in_loop(loop: BaseNode, status: CheckStatus): void {
	if (!applies(status)) return;
	const { writes, meanwhile } = writes_of_calls_in(loop, status);
	forget_written([...writes, ...destructor_writes(status)], status);
	forget_meanwhile(meanwhile, status);
}

/**
 * `n < xs.length && bump() > 0`: `bump` runs after the first comparison, so
 * what that proved of `n` no longer holds. With `mentioned`, only the globals
 * that expression reads.
 */
export function forget_globals_in_condition(
	condition: BaseNode,
	status: CheckStatus,
	mentioned?: BaseNode,
): void {
	if (!applies(status) || !has_call(condition)) return;
	const calls = writes_of_calls_in(condition, status);
	let writes = [...calls.writes, ...unguarded(calls.meanwhile, status)];
	if (mentioned) {
		const names = new Set<string>();
		collect_names(mentioned, names);
		writes = writes.filter((w) => names.has(w.path.split(".")[0]));
	}
	forget_written(writes, status);
}

function has_call(node: BaseNode): boolean {
	return (
		node.node_type === "func_call" ||
		node.node_type === "access_func" ||
		child_nodes(node).some(has_call)
	);
}

function collect_names(node: BaseNode, names: Set<string>): void {
	if (node.node_type === "value") names.add((node as ValueNode).value);
	for (const child of child_nodes(node)) collect_names(child, names);
}

/**
 * A parameter may really be a global (`show(names)`): inside the callee the
 * two names are one value, so a write to the global frees or changes what the
 * parameter reads. Reject the call that makes them one.
 */
export function check_global_arguments(
	node: FunctionCallNode | AccessFunctionCallNode,
	func: FunctionNode,
	places: (string[] | undefined)[],
	written: BaseNode[],
	receiver: BaseNode | undefined,
	receiver_type: Type | undefined,
	status: CheckStatus,
): void {
	if (status.spawned_call === node || !applies(status)) return;
	const calls = call_writes(func, [], receiver_type, status, true);
	const meanwhile = unguarded(calls.meanwhile, status);
	const writes = [...calls.writes, ...meanwhile];
	if (!writes.length) return;
	const offset = func.params[0]?.is_self_param ? 1 : 0;
	func.params.forEach((param, i) => {
		if (param.is_moved || param.is_variadic) return;
		const is_ref = !!(param.is_ref || param.type.is_ref);
		const type = param.is_self_param ? receiver_type : param.type;
		const is_plain_value =
			!type?.is_view && !type?.is_array && !!type && SCALARS.test(type.name ?? "");
		if (is_plain_value && !is_ref) return;
		const arg = i < offset ? receiver : written[i - offset];
		const reached = global_places(arg, i < offset ? undefined : places[i - offset], status);
		const place = reached.find((p) => writes.some((w) => overlap(w.path.split("."), p)));
		const write = place && writes.find((w) => overlap(w.path.split("."), place));
		if (!write) return;
		if (meanwhile.includes(write)) {
			add_error(
				status,
				"global_argument_changed",
				`'${place.join(".")}' is passed as '${param.name}', but '${func.name}' may wait, and another task can change the global '${write.path}' meanwhile --> pass a copy`,
				i < offset ? node.start : (arg?.start ?? node.start),
			);
			return;
		}
		add_error(
			status,
			"global_argument_changed",
			`'${place.join(".")}' is passed as '${param.name}', but '${func.name}' also changes the global '${write.path}' --> pass a copy, or have '${func.name}' use only one of them`,
			i < offset ? node.start : (arg?.start ?? node.start),
		);
	});
}

const SCALARS = /^(?:bool|char|byte|u?int(?:8|16|32|64)?|float(?:32|64)?)$/;

function overlap(a: string[], b: string[]): boolean {
	const shared = Math.min(a.length, b.length);
	for (let i = 0; i < shared; i++) if (a[i] !== b[i]) return false;
	return true;
}

/** The places in globals that an argument is, or points into. */
function global_places(
	arg: BaseNode | undefined,
	place: string[] | undefined,
	status: CheckStatus,
): string[][] {
	const named = place ?? place_of(arg);
	const places = named ? [named] : arg ? lent_places(arg, status) : [];
	return places.flatMap((at) => {
		if (mutable_global(at[0], status)) return [at];
		const owners = edges_of(status.values.findLast((v) => v.name === at[0])).map((e) => e.owner);
		return owners.filter((owner) => mutable_global(owner, status)).map((owner) => [owner]);
	});
}

/**
 * A call inside `with(jobs)` to a function that locks `jobs` itself waits
 * for a lock its own caller holds, forever. So does waiting for a task that
 * takes it: one the function starts in an `async` block, or one started in an
 * `async` block inside the `with`.
 */
export function check_relock(
	node: FunctionCallNode | AccessFunctionCallNode,
	func: FunctionNode,
	places: (string[] | undefined)[],
	receiver: BaseNode | undefined,
	status: CheckStatus,
): void {
	// A task's own `with`s don't matter to it: only those held until the `async`
	// block it starts in has waited for it.
	const in_task = status.spawned_call === node;
	const is_awaited = in_task && runs_in_started_task(node, status);
	if (in_task && !is_awaited) return;
	const held = in_task ? status.locks_held_by_async : status.with_targets;
	if (!held?.length || func.is_library) return;
	const args = func.params[0]?.is_self_param ? [place_of(receiver), ...places] : places;
	for (const lock of touches_of(func, "locks", status)) {
		const base = lock.global !== undefined ? [lock.global] : args[lock.param!];
		if (!base) continue;
		const target = [...base, ...lock.path].join(".");
		if (!held.includes(target)) continue;
		if (in_task) {
			add_error(
				status,
				"lock_already_held",
				`This task locks '${target}', which the 'with' around the 'async' block holds until the task ends, so both would wait forever --> start the task after the 'with' block`,
				node.start,
			);
			return;
		}
		add_error(
			status,
			"lock_already_held",
			`'${func.name}' locks '${target}', which this 'with' already holds, so it would wait forever --> call it after the 'with' block, or pass it the locked value`,
			node.start,
		);
		return;
	}
}

/** Whether `node` is what the `Thread(…)` now being started runs: a call or a lambda. */
export function runs_in_started_task(node: BaseNode, status: CheckStatus): boolean {
	const task = status.started_task as FunctionCallNode | undefined;
	return task?.node_type === "func_call" && task.params[0] === node;
}

/**
 * Locals are destroyed in the order they were declared, so what a `view`
 * field points into may be gone when its struct's `#destroy` runs.
 */
export function check_destroy_views(func: FunctionNode, status: CheckStatus): void {
	if (func.name !== "#destroy") return;
	for (const read of touches_of(func, "view_reads", status)) {
		if (read.param !== 0) continue;
		const field = read.path.join(".");
		const reader = read.via ? `'#destroy' calls '${read.via}', which reads` : "'#destroy' reads";
		add_error(
			status,
			"view_field_in_destroy",
			`${reader} the view field '${field}', but what it points into may already be freed --> keep an owned copy of what '#destroy' needs`,
			read.start,
		);
	}
}
