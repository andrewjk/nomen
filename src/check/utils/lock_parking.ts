import type AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type { WithInfo } from "../../parse/parse_with.ts";
import type CheckStatus from "../CheckStatus.ts";
import type_from_value_node from "./type_from_value_node.ts";

/** Instance methods that wait, by the receiver's type (its mono name's base). */
const WAITING_METHODS: Record<string, Set<string>> = {
	Channel: new Set(["receive", "receive_for"]),
	ChannelSet: new Set(["wait", "wait_for"]),
	Task: new Set(["result", "wait"]),
};

/** Static calls that wait: `Time.sleep(…)`, `Task.sleep_ms(…)`. */
const WAITING_STATICS: Record<string, Set<string>> = {
	Time: new Set(["sleep", "sleep_ms"]),
	Task: new Set(["sleep", "sleep_ms"]),
};

export interface LockParking {
	start: number;
	message: string;
}

/**
 * Calls written directly in a `with` body that wait — a channel receive, a
 * task result, a sleep — while the block holds its lock: every other task
 * that needs the lock waits too (and if the awaited task needs it, neither
 * finishes). A nested function or lambda runs later, outside the lock, so
 * its body is skipped; a waiting call inside a function the body calls is
 * not seen.
 */
export default function find_parking_under_lock(
	root: BaseNode,
	status: CheckStatus,
): LockParking[] {
	const found: LockParking[] = [];
	const walk = (node: BaseNode, lock: string | undefined): void => {
		if (node.node_type === "func") lock = undefined;
		const info = (node as { with_info?: WithInfo }).with_info;
		if (node.node_type === "block" && info) lock = info.target_text;
		if (lock && node.node_type === "access") {
			const name = waiting_call(node as AccessNode, status);
			if (name) {
				found.push({
					start: node.start,
					message: `'${name}' waits while '${lock}' is locked — every other task that needs the lock waits too; copy what you need out and wait after the 'with' block`,
				});
			}
		}
		for (const child of child_nodes(node)) walk(child, lock);
	};
	walk(root, undefined);
	return found;
}

/** The call's name when `access` is a waiting call (`ch.receive()`). */
function waiting_call(access: AccessNode, status: CheckStatus): string | undefined {
	if (access.access?.node_type !== "access_func") return undefined;
	const name = (access.access as AccessFunctionCallNode).name;
	const target = access.target;
	if (target.node_type === "value") {
		const statics = WAITING_STATICS[(target as ValueNode).value];
		if (statics?.has(name)) return `${(target as ValueNode).value}.${name}`;
	}
	const type = type_from_value_node(target, status);
	const base = type?.name?.split("_")[0];
	if (base && WAITING_METHODS[base]?.has(name)) return name;
	return undefined;
}
