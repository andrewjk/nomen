import BreakNode from "../nodes/BreakNode.ts";
import { emit_nursery_joins_on_loop_exit_c } from "./build_async_block_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { c_loop_break, reclaim_to_loop_body } from "./utils/c_scope.ts";

export default function build_break_node(node: BreakNode, status: BuildStatus) {
	// Reclaim declarations from the current scope up through the innermost
	// loop's body frame before jumping. Without this, `break` leaks every
	// declaration in the scopes it exits (their scope-exit auto_free is dead
	// code after the jump). Mirrors aarch64's emit_cleanup_to_loop_depth.
	// An `async` block between here and the loop is left early: cancel and
	// join its tasks before its locals are reclaimed.
	emit_nursery_joins_on_loop_exit_c(status);
	reclaim_to_loop_body(status);
	// Persist any mutated `for ref x` loop variable before exiting.
	status.loop_writebacks?.[status.loop_writebacks.length - 1]?.();
	// Inside a lowered `match` (a C `switch`), a plain `break` would only
	// leave the switch: c_loop_break jumps past the loop instead.
	status.code += `${c_loop_break(status)}\n`;
}
