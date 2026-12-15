import type { NirStmt } from "../nir/nir.ts";
import AsyncBlockNode from "../nodes/AsyncBlockNode.ts";
import build_auto_free from "./build_auto_free.ts";
import build_node from "./build_node.ts";
import { ensure_concurrency_runtime } from "./build_spawn_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { build_block_with_cursor } from "./emit_nir.ts";
import { enter_c_scope, leave_c_scope } from "./utils/c_scope.ts";

/**
 * Build an `async { ... }` nursery block.
 *
 * Emits a scope with a fixed-capacity future-pointer array. Spawns inside
 * the block (detected via status.nursery_stack) push their future pointer
 * to the array and take a future reference for the nursery. At block exit,
 * the nursery waits on every future, then releases its reference (waiting
 * is idempotent, so a Task the user already waited on joins instantly).
 *
 * The join runs BEFORE block-scoped locals are destroyed: a still-running
 * task may hold pointers into those locals (e.g. a Channel declared in the
 * nursery), so they must stay alive until every task has finished.
 *
 * If a timeout is specified (`async(timeout = N) { ... }`), the join loop
 * uses timed waits. When the deadline expires, remaining tasks are cancelled
 * and the nursery exits.
 *
 * v1: fixed capacity (64 tasks per nursery). Exceeding it is undefined
 * behavior — a real implementation would grow or use a linked list.
 */
export default function build_async_block_node(
	node: AsyncBlockNode,
	status: BuildStatus,
	nir?: NirStmt & { kind: "async_block" },
) {
	const id = status.spawn_counter ?? 0;
	status.spawn_counter = id + 1;

	// The block's own join loop references the runtime unconditionally
	// (__nomen_future_wait / __nomen_future_release — and the race-mode
	// helpers), so this build always pulls the runtime in (deduped;
	// ASYNC.md: the dependency is the emitted code's own).
	ensure_concurrency_runtime(status);

	const futures_name = `__nomen_nursery_${id}_futures`;
	const count_name = `__nomen_nursery_${id}_count`;
	const cap_name = `__nomen_nursery_${id}_cap`;

	if (!status.nursery_meta) status.nursery_meta = new Map();
	status.nursery_meta.set(id, { mode: node.mode ?? "all", has_deadline: !!node.timeout });

	status.code += `{\n`;
	// Growable futures list (FOLLOWUP.md: the fixed array was first capped at
	// 64, then at 65536 with a 512 KB allocation for every nursery — even a
	// spawn-free block). The list starts empty; __nomen_nursery_track grows
	// it by realloc on each registration.
	status.code += `\tstruct nomen_future **${futures_name} = NULL;\n`;
	status.code += `\tint ${count_name} = 0;\n`;
	status.code += `\tint ${cap_name} = 0;\n`;
	// Declare the user-named Nursery capability (if any) pointing at this
	// block's tracking slots, so the escape hatch (`ref name` /
	// `name.start(...)`) can register spawned futures with this nursery —
	// the registration helper writes through these pointers, so a realloc
	// inside a helper function updates the block's own list in place.
	if (node.nursery_name) {
		status.code += `\tstruct Nursery ${node.nursery_name};\n`;
		status.code += `\t${node.nursery_name}.futures_ptr = (unsigned long long)&${futures_name};\n`;
		status.code += `\t${node.nursery_name}.count_ptr = (unsigned long long)&${count_name};\n`;
		status.code += `\t${node.nursery_name}.cap_ptr = (unsigned long long)&${cap_name};\n`;
	}

	// If timeout is specified, compute deadline (absolute ms since epoch).
	let deadline_var = "";
	if (node.timeout) {
		deadline_var = `_deadline_ms_${id}`;
		status.code += `\tlong long ${deadline_var};\n`;
		status.code += `\t{\n`;
		status.code += `\t\tstruct timespec _ts;\n`;
		status.code += `\t\tclock_gettime(CLOCK_REALTIME, &_ts);\n`;
		status.code += `\t\tlong long _now_ms = (long long)_ts.tv_sec * 1000 + _ts.tv_nsec / 1000000;\n`;
		status.code += `\t\t${deadline_var} = _now_ms + (long long)`;
		build_node(node.timeout, status);
		status.code += `;\n`;
		status.code += `\t}\n`;
		// The body runs under the deadline: its own waits stop at it too.
		status.code += `\t__nomen_deadline_enter(${deadline_var});\n`;
	}

	const old_scoped_declarations = status.scoped_declarations;
	status.scoped_declarations = enter_c_scope(status);
	const old_deferred_frees = status.deferred_frees;
	status.deferred_frees = [];

	status.nursery_stack ??= [];
	status.nursery_stack.push(id);

	build_block_with_cursor(node, nir?.body, status);

	status.nursery_stack.pop();

	emit_nursery_join_c(status, id);

	build_auto_free(status);

	status.code += `}\n`;

	leave_c_scope(status);
	status.scoped_declarations = old_scoped_declarations;
	status.deferred_frees = old_deferred_frees;
}

/**
 * Emit one nursery's join sequence: the race-mode wait (if any), the
 * wait+release loop over every registered future, and the futures-list
 * free. Shared by the block exit and the RETURN path — a `return` inside an
 * `async { }` block must route through the join (the structured-concurrency
 * contract: the block's scoped resources must not die under still-running
 * tasks, and the per-future release must not be skipped). The names are
 * deterministic per nursery id, so a return site inside the block can
 * re-emit the same sequence textually (the block's tracking locals are
 * still in C scope there).
 */
export function emit_nursery_join_c(status: BuildStatus, id: number, early_exit = false): void {
	const meta = status.nursery_meta?.get(id) ?? { mode: "all", has_deadline: false };
	const futures_name = `__nomen_nursery_${id}_futures`;
	const count_name = `__nomen_nursery_${id}_count`;
	const idx_name = `__nomen_nursery_${id}_i`;
	// The deadline slot is computed at BLOCK ENTRY (before the body runs —
	// the SPEC's deadline contract), so its local is in scope at a return
	// site inside the block; at block exit the same local is reused.
	const deadline_var = meta.has_deadline ? `_deadline_ms_${id}` : "";
	if (early_exit) {
		status.code += `\t// early exit from async block: cancel and join nursery ${id}\n`;
	}
	const is_race = meta.mode === "race";
	if (is_race) {
		// Race mode: wait until any future completes (or the deadline hits),
		// then cancel the remaining tasks, then join + release every future
		// (the join is a no-op for tasks already finished; cancelled tasks
		// get a brief grace period via the deadline-extended wait below).
		status.code += `\t__nomen_nursery_race_wait((struct nomen_future **)${futures_name}, ${count_name}, ${deadline_var ? deadline_var : "0"});\n`;
	}
	status.code += `\tfor (int ${idx_name} = 0; ${idx_name} < ${count_name}; ${idx_name}++) {\n`;
	status.code += `\t\tstruct nomen_future *_f = (struct nomen_future *)${futures_name}[${idx_name}];\n`;
	if (is_race || early_exit) {
		// Cancel anything still running, then wait for it to stop. An early
		// exit (`return`, `!`, `break`, `continue`) leaves nothing to
		// consume the remaining tasks, so they are cancelled like race
		// losers; a finished task ignores the cancel.
		status.code += `\t\t__nomen_future_cancel(_f);\n`;
		status.code += `\t\t__nomen_future_join(_f);\n`;
	} else if (deadline_var) {
		status.code += `\t\tint _done = __nomen_future_timedwait(_f, ${deadline_var});\n`;
		status.code += `\t\tif (!_done) {\n`;
		// Timeout expired — cancel this task and any remaining tasks (the
		// helper wakes a fiber parked on the future so it observes it),
		// then wait for done UNCONDITIONALLY. A bounded grace here would
		// release a future whose task is still running and let the block
		// exit free its resources (a Channel under a still-blocked
		// receiver) — memory corruption. Waiting honors the nursery's
		// join-before-exit contract; a task that never observes
		// cancellation hangs the join, which is the documented
		// kill-trampoline gap (FOLLOWUP.md), not a soundness hole.
		status.code += `\t\t\t__nomen_future_cancel(_f);\n`;
		status.code += `\t\t\t__nomen_future_join(_f);\n`;
		status.code += `\t\t}\n`;
	} else {
		status.code += `\t\t__nomen_future_join(_f);\n`;
	}
	status.code += `\t\t__nomen_future_release(_f);\n`;
	status.code += `\t}\n`;

	// Release the futures list once the join (and race wait) are done. Any
	// late registration through a passed Nursery happens before this point.
	// NULL (nothing was ever registered) frees nothing.
	status.code += `\tfree(${futures_name});\n`;
	if (deadline_var) status.code += `\t__nomen_deadline_exit();\n`;
}

/**
 * Cancel and join every nursery a `break`/`continue` leaves: those opened
 * inside the innermost loop (innermost first).
 */
export function emit_nursery_joins_on_loop_exit_c(status: BuildStatus): void {
	const frame = status.c_loop_breaks?.[status.c_loop_breaks.length - 1];
	const stack = status.nursery_stack;
	if (!frame || !stack?.length) return;
	const base = Math.max(frame.nursery_depth ?? 0, status.function_nursery_depth ?? 0);
	for (let i = stack.length - 1; i >= base; i--) {
		emit_nursery_join_c(status, stack[i], true);
	}
}

/**
 * Emit the join sequence for every nursery the current `return` must route
 * through — innermost first. Only nurseries belonging to the CURRENT
 * function (stack depth >= the function's entry depth) apply: a lambda
 * defined inside an `async { }` block inherits the block's id on
 * nursery_stack (for lexical spawn captures), but its `return` exits the
 * lambda, whose frame has no nursery state.
 */
export function emit_nursery_joins_on_return_c(status: BuildStatus): void {
	if (status.nursery_stack?.length) {
		const base = status.function_nursery_depth ?? 0;
		for (let i = status.nursery_stack.length - 1; i >= base; i--) {
			emit_nursery_join_c(status, status.nursery_stack[i], true);
		}
	}
	if (status.entry_main_body) emit_daemon_exit_c(status);
}

/**
 * main's exit path, ahead of its scope-exit frees: end the process there if
 * a detached daemon is still running, since it may still be using a global
 * (or anything else main owns) those frees would release. Only a build
 * with the concurrency runtime can have a daemon.
 */
export function emit_daemon_exit_c(status: BuildStatus): void {
	if (status.used_fibers) status.code += `__nomen_daemon_exit();\n`;
}
