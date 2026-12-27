import type BaseNode from "../../nodes/BaseNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import { tasks_made, unlocked_writes } from "./callee_effects.ts";
import type { TaskMade } from "./callee_effects.ts";
import { is_self_synchronised, types_on_path } from "./task_lends.ts";

export interface TaskRace {
	start: number;
	message: string;
}

const LOOPS = new Set(["for", "while"]);
const BRANCHES = new Set(["if", "switch", "match"]);

/**
 * Tasks that write the same global while both may be running. A `ref` argument
 * belongs to one task (task_lends.ts), but a global isn't passed. It is only a
 * warning: a write under a lock is left out, but not every way of taking turns
 * can be seen. A task that writes what another only reads isn't reported.
 */
export default function find_task_races(root: BaseNode, status: CheckStatus): TaskRace[] {
	const found: TaskRace[] = [];
	for (const tasks of tasks_made(root, status)) {
		const writers = tasks.map((task) => ({ task, writes: shared_writes(task, status) }));
		for (const [i, { task, writes }] of writers.entries()) {
			const again = repeats(task) ? writes[0] : undefined;
			const other = writers
				.slice(0, i)
				.filter((w) => overlap(w.task, task))
				.flatMap((w) => writes.filter((path) => w.writes.some((p) => same_place(p, path))))[0];
			const path = other ?? again;
			if (path === undefined) continue;
			const who = other
				? "another task writes"
				: "each pass of this loop starts a task that writes";
			found.push({
				start: task.start,
				message: `${who} the global '${path}'${other ? " at the same time as this one" : ", and they run at the same time"} --> return the result instead, or share it through a Locked<T>, Atomic or Channel`,
			});
		}
	}
	return found;
}

function shared_writes(task: TaskMade, status: CheckStatus): string[] {
	return [...unlocked_writes(task, status)].filter((path) => {
		const [name, ...fields] = path.split(".");
		const type = status.values.find((v) => v.is_global && v.name === name)?.type;
		return !types_on_path(type, fields, status).some((t) => is_self_synchronised(t, status));
	});
}

/** `state` and `state.items`, but not `state.items` and `state.names`. */
function same_place(a: string, b: string): boolean {
	return a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
}

/** The nodes that a task's end is inside: its `async` block, or its function. */
function inside(task: TaskMade): BaseNode[] {
	return task.block ? task.stack.slice(task.stack.lastIndexOf(task.block) + 1) : task.stack;
}

/** Whether a loop starts the task again before the last one has ended. */
function repeats(task: TaskMade): boolean {
	if (!task.block && !task.is_detached) return false;
	return inside(task).some((node) => LOOPS.has(node.node_type) && !task.waited_in?.includes(node));
}

/** Whether `second`, made later, can start while `first` runs. */
function overlap(first: TaskMade, second: TaskMade): boolean {
	const together = first.block
		? first.block === second.block
		: first.is_detached && second.is_detached;
	if (!together) return false;
	if (first.waited_at !== undefined && first.waited_at < second.made_at) return false;
	const split = first.stack.findIndex((node, i) => node !== second.stack[i]);
	return split <= 0 || !BRANCHES.has(first.stack[split - 1].node_type);
}
