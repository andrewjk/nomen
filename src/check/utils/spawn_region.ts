import add_error from "../../add_error.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { holds_async_scoped } from "./async_scoped_escape.ts";
import is_async_scoped_type from "./is_async_scoped_type.ts";
import is_sendable_type from "./is_sendable_type.ts";
import { is_owning_struct_type } from "./ownership.ts";
import { find_lend, lend_to_task, lent_place, report_ref_lend } from "./task_lends.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * STRUCT_PLAN_3 Phase N — checked region borrows at the task boundary.
 *
 * Class and trait arguments to a `Spawnable` construction are SHARED pointers
 * (the env aliases the instance — build_magic_ctor, "Class and trait args
 * stay shared pointers"). `Sendable` gates aliasability but not LIFETIME: a
 * donor whose scope ends before the task stops reading the alias dangles.
 * Two rules close the dangles that have a static bound:
 *
 * - **The root rule (N1a R2, transition era per N1b E3)** — inside an
 *   `async { }` block the join at the closing brace is the bound: a shared
 *   argument's ROOT (the variable at the base of the access path) must be
 *   declared in the async block's own scope or outside it — never in a
 *   nested block (a loop body whose iteration ends first) — and a fresh
 *   class temporary must be constructed in the block's own scope (its
 *   anchor lives there). Params and globals always pass.
 * - **Detach owns its captures (N2/R4)** — `.detach()` has no join anywhere:
 *   a daemon outlives every scope, so a shared class/trait argument has
 *   nothing bounding it. The chained form `Thread(fn(x)).detach()` rejects
 *   every non-`mv` class/trait argument unconditionally (globals exempt —
 *   process lifetime).
 */

/** Whether `type_name` is a SHARED-REFERENCE type (class or trait) — the
 *  kinds packed into a task env as a bare pointer. */
function is_shared_reference_type(type_name: string | undefined, status: CheckStatus): boolean {
	if (!type_name) return false;
	if (status.traits.some((t) => t.name === type_name)) return true;
	return !!structs_named(status.structs, type_name).find((s) => s.is_class);
}

/**
 * The root variable an argument's access path is based on (`m` in `m`,
 * `holder` in `holder.field`), or undefined when the argument is a fresh
 * value (a call/constructor result — no lexical donor).
 */
export function spawn_arg_root_name(param: BaseNode): string | undefined {
	return spawn_arg_root(param);
}

function spawn_arg_root(param: BaseNode): string | undefined {
	let node = param;
	while (node.node_type === "access") {
		node = (node as AccessNode).target;
	}
	if (node.node_type === "value") {
		const name = (node as ValueNode).value;
		return name === "null" ? undefined : name;
	}
	return undefined;
}

/**
 * The scope depth of the innermost enclosing `async` block's BODY (where its
 * locals live and where the join runs), or undefined outside any async block.
 */
function innermost_nursery_depth(status: CheckStatus): number | undefined {
	const depths = status.nursery_scope_depths;
	return depths?.length ? depths[depths.length - 1] : undefined;
}

/**
 * Whether `type_name` is an OWNING VALUE STRUCT (owns heap resources — a
 * `List`/`Buffer` field, a `#destroy`, heap string fields). Borrowing one
 * into a task env (R1) needs the region proof; outside a nursery the pack
 * keeps the env deep-copy (no join exists to bound a borrow).
 */
function is_owning_struct_name(type_name: string | undefined, status: CheckStatus): boolean {
	if (!type_name) return false;
	const st = structs_named(status.structs, type_name).find((s) => !s.is_class && !s.is_simple_type);
	if (!st) return false;
	return is_owning_struct_type(new Type(type_name), status);
}

/**
 * Whether `arg_type` is a non-view, non-array OWNING VALUE STRUCT — the R1
 * borrow-eligible shape inside a nursery.
 */
export function is_owning_spawn_arg(arg_type: Type, status: CheckStatus): boolean {
	if (arg_type.is_view || arg_type.is_array || !arg_type.name) return false;
	return is_owning_struct_name(arg_type.name, status);
}

/**
 * The region classification of one spawn argument (STRUCT_PLAN_3 N1a R1):
 * which arguments BORROW from the caller (and so need the root rule and the
 * R3 freeze) versus pack by copy/transfer. Only meaningful inside an
 * `async` block; `moved` is the callee parameter's `mv T` flag.
 */
export function spawn_arg_region_class(
	arg_type: Type,
	moved: boolean | undefined,
	status: CheckStatus,
	named = false,
): "borrow" | "copy" | "transfer" {
	if (moved) return "transfer";
	if (arg_type.is_view && !arg_type.is_array) return "borrow";
	// An array rides as its handle: the elements stay the caller's.
	if (arg_type.is_array && !arg_type.is_view && named) return "borrow";
	if (is_shared_reference_type(arg_type.name, status)) return "borrow";
	if (is_owning_struct_name(arg_type.name, status)) return "borrow";
	return "copy";
}

/**
 * N1a R3, the freeze's write gate: from the construction until the enclosing
 * `async` block exits, a borrowed root is const (`'m' is borrowed by the
 * 'worker' spawn until this 'async' block exits`). The lends of every
 * enclosing block count (task_lends.ts). Called from every mutation path with
 * the ROOT variable's name and the field path written (none for all of it).
 * Returns true when the name is frozen (the error has been added). The
 * message names the spawn that lent the root — the disclosure is retroactive
 * (the lend itself rides the unspelled read-only default flavor), so it must
 * at least be precise.
 */
export function enforce_root_not_frozen(
	name: string,
	status: CheckStatus,
	start: number,
	path?: string[],
	writes_iterated_element = false,
): boolean {
	if (!writes_iterated_element && enforce_not_iterated(name, status, start, path)) return true;
	return enforce_not_lent(name, status, start, path ?? []);
}

/** The write gate for a place a call takes by `ref` (`add(ref s.items)`). */
export function enforce_place_not_frozen(param: BaseNode, status: CheckStatus): void {
	const { root, path } = lent_place(param);
	if (root.node_type === "value") {
		enforce_not_lent((root as ValueNode).value, status, param.start, path);
	}
}

function enforce_not_lent(
	name: string,
	status: CheckStatus,
	start: number,
	path: string[],
): boolean {
	const lend = find_lend(name, path, status, () => true);
	if (lend?.is_ref && !lend.is_synchronised) {
		report_ref_lend(name, lend, status, start);
		return true;
	}
	if (lend) {
		add_error(
			status,
			"borrowed_until_async",
			`'${name}' is borrowed by ${lend.task_label} until this 'async' block exits — it is read-only here (mv a copy in, or mv it in at the spawn)`,
			start,
		);
		return true;
	}
	return false;
}

/**
 * N1a R2 / N1b E3 — the root rule for a spawn argument borrowed into a task
 * (shared class/trait since tranche 1; mv value structs and views since
 * R1). Called from the Sendable validation site.
 */
export function enforce_spawn_arg_region(
	call: FunctionCallNode,
	param: BaseNode,
	arg_type: Type,
	status: CheckStatus,
	is_ref_borrow = false,
	task_label = "a task",
): void {
	if ((status.nursery_depth ?? 0) === 0) return;
	const root = spawn_arg_root(param);
	const named = root !== undefined && status.values.some((v) => v.name === root);
	const klass = is_ref_borrow ? "borrow" : spawn_arg_region_class(arg_type, false, status, named);
	if (klass !== "borrow") return;
	const join_depth = innermost_nursery_depth(status);
	if (join_depth === undefined) return;

	const decl = root !== undefined ? status.values.findLast((v) => v.name === root) : undefined;
	let bound: boolean;
	let named_donor = false;
	if (decl) {
		named_donor = true;
		// Globals and params outlive the join; a local without a recorded
		// depth (should not happen) fails open.
		bound = decl.is_global || decl.decl_depth === undefined || decl.decl_depth <= join_depth;
	} else {
		// No named donor: a fresh temporary, or a checker-hoisted call-arg
		// temp (`const _param_N = <arg>`, declared in the construction's own
		// block once its statement checks). Either way the CONSTRUCTION's
		// scope is the anchor's scope — it must reach the join.
		bound = status.scope_depth <= join_depth;
	}
	if (!bound) {
		if (named_donor && root) {
			add_error(
				status,
				"does_not_outlive_task",
				`'${root}' does not outlive the task — the join at 'async' happens after '${root}'s scope ends; declare '${root}' in the 'async' block's scope or outside it, or mv it in ('mv ${root}')`,
				param.start,
			);
		} else {
			add_error(
				status,
				"task_shares_temporary",
				`this task shares a temporary ${arg_type.name ?? ""} that dies before the 'async' join — bind it to a local in the 'async' block's scope and pass the local`,
				param.start,
			);
		}
		return;
	}
	// R3: the bound donor is const from here to the block exit — EXCEPT
	// `Task` handles: sharing a task's handle and then cancelling/waiting on
	// it IS the coordination protocol (`t.cancel()` after a spawn is the
	// sanctioned shape, N1's "with(m) stays legal for shareable types"
	// position). The region rule above still bounds the handle's scope.
	if (arg_type.name !== "Task") lend_to_task(call, param, is_ref_borrow, task_label, status);
}

/**
 * N2 / R4 — a detached task owns its captures. Called from the access-func
 * check for the CHAINED daemon form `Thread(fn(args)).detach()` /
 * `Coroutine(fn(args)).detach()` (a construction stored in a variable and
 * detached later is not flow-tracked — recorded as a gap). A class/trait
 * argument crosses as a shared pointer and a daemon has no join to bound it,
 * so every non-`mv` shared-reference argument is rejected. Globals are
 * exempt (process lifetime). The closure form is checked through its
 * captures: a class/trait capture cannot be mv-spelled, so it is rejected
 * outright.
 */
export function enforce_detach_owns_captures(ctor: FunctionCallNode, status: CheckStatus): void {
	const first = ctor.params[0];
	if (!first) return;

	// The closure form: the env owns scalar/mv captures, but a CLASS or
	// TRAIT capture is a shared pointer (the Sendable gate) with no join to
	// bound it — reject.
	if (first.node_type === "func") {
		const lambda = first as FunctionNode;
		// A task (or a closure holding one) belongs to its `async` block,
		// which a daemon outlives.
		if (holds_async_scoped(lambda, status)) {
			add_error(
				status,
				"detached_task_cannot_capture",
				"a detached task can't capture a started task — it belongs to the 'async' block it was started in, which a detached task outlives",
				first.start,
			);
			return;
		}
		for (const cap of lambda.captures ?? []) {
			if (is_shared_reference_type(cap.type?.name, status)) {
				add_error(
					status,
					"detached_task_captures_reference",
					`detached task captures '${cap.name ?? cap.type?.name}' by reference — detach owns its captures; capture nothing shared, or spawn it into a nursery that outlives the use`,
					first.start,
				);
			}
		}
		return;
	}
	if (first.node_type !== "func_call") return;

	// The call form: moved args transfer ownership; everything else shared.
	const call = first as FunctionCallNode;
	const callee_params = (call.resolved_function as FunctionNode | undefined)?.params?.filter(
		(p) => !p.is_self_param,
	);
	for (let i = 0; i < call.params.length; i++) {
		const param = call.params[i];
		let arg_type: Type = type_from_value_node(param, status);
		const stamped = (param as unknown as { type?: Type }).type;
		if (!arg_type.name && stamped?.name) arg_type = stamped;
		// An `AsyncScoped` value (a started `Task`) belongs to its `async`
		// block, which a daemon outlives — not even `mv` can hand it over.
		if (is_async_scoped_type(arg_type.name, status)) {
			add_error(
				status,
				"detached_task_cannot_take",
				`a detached task can't take a ${arg_type.name} — it belongs to the 'async' block it was started in, which a detached task outlives`,
				param.start,
			);
			continue;
		}
		if (callee_params?.[i]?.is_moved) continue;
		if (!is_shared_reference_type(arg_type.name, status)) continue;
		// A process-lifetime global is a sound share for a daemon.
		const root = spawn_arg_root(param);
		if (root !== undefined) {
			const decl = status.values.findLast((v) => v.name === root);
			if (decl?.is_global) continue;
		}
		// Sendable is irrelevant here: even a Sendable class is a shared
		// mutable instance, and nothing bounds the daemon's reads. A hoisted
		// `_param_N` temp (no StackValue) counts as an unnamed temporary.
		const named =
			root !== undefined &&
			!root.startsWith("_param_") &&
			!!status.values.findLast((v) => v.name === root);
		if (named && root) {
			add_error(
				status,
				"detached_task_captures_reference",
				`detached task captures '${root}' by reference — detach owns its captures; mv it in ('mv ${root}'), or spawn it into a nursery that outlives the use`,
				param.start,
			);
		} else {
			add_error(
				status,
				"detached_task_captures_temporary",
				`detached task captures a temporary ${arg_type.name ?? ""} by reference — detach owns its captures; bind it to a local and mv it in, or spawn it into a nursery that outlives the use`,
				param.start,
			);
		}
	}
}

/**
 * Convenience used by the Sendable validator: whether an argument that
 * already passed the Sendable gate is a shared reference (so the region
 * rule applies to it).
 */
export function is_sendable_shared_reference(
	type_name: string | undefined,
	status: CheckStatus,
): boolean {
	return is_sendable_type(type_name, status) && is_shared_reference_type(type_name, status);
}

/**
 * A for-of loop over a List borrows each element in turn, and its bound
 * re-reads the length every iteration: the body may read the container but
 * not change it. `path` is the written field path under `name` (`undefined`
 * for a whole-root write or move); a write conflicts when either path
 * contains the other.
 */
export function enforce_not_iterated(
	name: string,
	status: CheckStatus,
	start: number,
	path: string[] | undefined,
	/** Another task may change it during the wait at `start`. */
	in_wait = false,
): boolean {
	const entry = status.iterated_containers?.find(
		(c) =>
			c.root === name &&
			(path === undefined ||
				c.path.slice(0, path.length).every((p, i) => p === path[i]) ||
				path.slice(0, c.path.length).every((p, i) => p === c.path[i])),
	);
	if (!entry) return false;
	const shown = [entry.root, ...entry.path].join(".");
	if (in_wait) {
		add_error(
			status,
			"mutated_while_iterating",
			`This may wait, and another task can change '${shown}' meanwhile, while a for-of loop iterates it --> loop over a copy (${shown}.copy())`,
			start,
		);
		return true;
	}
	add_error(
		status,
		"mutated_while_iterating",
		`cannot change '${shown}' while a for-of loop iterates it — ${entry.advice ?? `loop over its indices instead (for i of 0..${shown}.length)`}`,
		start,
	);
	return true;
}
