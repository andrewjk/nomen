import type BuildStatus from "../build_c/BuildStatus.ts";
import { emit_nursery_joins_on_loop_exit_a64 } from "./build_async_block_node.ts";
import { emit_cleanup_to_loop_depth } from "./utils/auto_destroy.ts";
import { emit_asm } from "./utils/code_buffer.ts";

export default function build_continue_node(status: BuildStatus) {
	const loop = status.loop_labels?.[status.loop_labels.length - 1];
	if (loop) {
		// An `async` block between here and the loop is left early: cancel
		// and join its tasks before its locals are reclaimed.
		emit_nursery_joins_on_loop_exit_a64(status);
		emit_cleanup_to_loop_depth(status);
		// Persist any mutated `for ref x` loop variable before continuing.
		status.loop_writebacks?.[status.loop_writebacks.length - 1]?.();
		emit_asm(status, `b ${loop.start}\n`);
	}
}
