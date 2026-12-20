import ContinueNode from "../nodes/ContinueNode.ts";
import { emit_nursery_joins_on_loop_exit_c } from "./build_async_block_node.ts";
import build_node from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { reclaim_to_loop_body } from "./utils/c_scope.ts";

export default function build_continue_node(node: ContinueNode, status: BuildStatus) {
	// Reclaim declarations from the current scope up through the innermost
	// loop's body frame before jumping — `continue` skips the loop body's
	// scope-exit auto_free, so those declarations would otherwise leak each
	// iteration. Mirrors aarch64's emit_cleanup_to_loop_depth.
	const update = status.loop_updates?.[status.loop_updates.length - 1];
	if (update) {
		// Each copy of the update declares its own temporaries.
		const emitted = status.emitted_allocations && new Set(status.emitted_allocations);
		build_node(update, status);
		status.emitted_allocations = emitted;
		status.code += ";\n";
	}
	// An `async` block between here and the loop is left early: cancel and
	// join its tasks before its locals are reclaimed.
	emit_nursery_joins_on_loop_exit_c(status);
	reclaim_to_loop_body(status);
	// Persist any mutated `for ref x` loop variable before continuing.
	status.loop_writebacks?.[status.loop_writebacks.length - 1]?.();
	status.code += `continue;\n`;
}
