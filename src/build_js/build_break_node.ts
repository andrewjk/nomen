import type BaseNode from "../nodes/BaseNode.ts";
import { emit, loop_exit_is_nonlocal } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";

/** `break` (loop labels are not in the v1 subset). Inside a value branch's
 *  IIFE it throws the sentinel its loop catches (emit_loop_body). */
export default function build_break_node(node: BaseNode, status: BuildStatus): void {
	void node;
	emit(status, loop_exit_is_nonlocal(status) ? "throw __NOMEN_BREAK;" : "break;");
}
