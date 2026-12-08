import type BaseNode from "../nodes/BaseNode.ts";
import { emit, loop_exit_is_nonlocal } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";

/** `continue` (loop labels are not in the v1 subset). */
export default function build_continue_node(node: BaseNode, status: BuildStatus): void {
	void node;
	// Inside a value branch's IIFE: throw the sentinel; the loop's catch runs
	// the update and continues (emit_loop_body).
	if (loop_exit_is_nonlocal(status)) {
		emit(status, "throw __NOMEN_CONTINUE;");
		return;
	}
	// A `for … of` update clause sits at the end of the body, which
	// `continue` skips: run it here first.
	const update = status.loop_updates?.[status.loop_updates.length - 1];
	if (update) emit(status, `${update};`);
	emit(status, "continue;");
}
