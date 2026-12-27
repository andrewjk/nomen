import add_error from "../add_error.ts";
import BreakNode from "../nodes/BreakNode.ts";
import ContinueNode from "../nodes/ContinueNode.ts";
import type CheckStatus from "./CheckStatus.ts";
import clone_status from "./utils/clone_status.ts";
import { note_loop_exit } from "./utils/loop_borrows.ts";
import { report_left_in_loop, report_unended } from "./utils/must_end.ts";

export default function check_break_or_continue_node(
	node: BreakNode | ContinueNode,
	status: CheckStatus,
) {
	// Go up the stack looking for a for or while node
	let found = false;
	for (let i = status.stack.length - 1; i >= 0; i--) {
		if (status.stack[i].node_type === "for" || status.stack[i].node_type === "while") {
			found = true;
			break;
		}
	}

	// A value with no implicit ending, declared inside the loop, must be
	// finished (or moved on) before the loop is left or restarted.
	if (found && status.loop_value_base !== undefined) {
		report_unended(
			status.values.slice(status.loop_value_base),
			status,
			node.start,
			node.node_type === "break" ? "break" : "continue",
		);
	}

	if (found && node.node_type === "break") report_left_in_loop("break", status, node.start);

	if (!found) {
		const description = node.node_type.substring(0, 1).toUpperCase() + node.node_type.substring(1);
		add_error(
			status,
			"break_outside_loop",
			`${description} must be inside a for or while loop`,
			node.start,
		);
	}
	if (found) note_loop_exit(node.node_type as "break" | "continue", status);
	if (node.node_type === "continue") status.loop_continues?.push(clone_status(status));
	else status.loop_breaks?.push(clone_status(status));
}
