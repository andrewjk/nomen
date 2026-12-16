import type AsyncBlockNode from "../nodes/AsyncBlockNode.ts";
import { capture_body, emit, expr, stmt } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { js_name } from "./names.ts";

/**
 * `async { ... }` — the JS backend runs the nursery INLINE, in source order.
 *
 * Concurrency is omitted rather than emulated: every `Thread(...).start()` /
 * `Coroutine(...).start()` / `nursery.start(...)` inside the block runs its task
 * synchronously before returning, so the implicit join at the closing brace is
 * already satisfied. A timeout still cancels: see build_body. A named nursery (`async pool { ... }`) becomes a plain
 * object that `pool.start(Thread(...))` accepts.
 */
export default function build_async_block_node(node: AsyncBlockNode, status: BuildStatus): void {
	emit(status, "{");
	status.indent += 1;
	build_nursery(node, status);
	build_body(node, status);
	status.indent -= 1;
	emit(status, "}");
}

/** The value form of `async { ... }` (rare, but the checker can wrap one in a
 *  `let`): an IIFE that runs the block and yields `undefined`. */
export function build_async_block_expression(node: AsyncBlockNode, status: BuildStatus): string {
	const body = capture_body(status, () => {
		build_nursery(node, status);
		build_body(node, status);
	});
	return `(() => {\n${body}${"\t".repeat(status.indent)}})()`;
}

/**
 * The block's statements. A timeout is a deadline for everything that runs
 * inside the block (it all runs inline): `Task.current_cancelled()`,
 * `Task.check_cancelled()` and `Task.sleep_ms` report cancellation once it
 * has passed, and sleeps stop at it. The deadline is computed before the
 * body runs and dropped however the body leaves.
 */
function build_body(node: AsyncBlockNode, status: BuildStatus): void {
	if (!node.timeout) {
		for (const statement of node.statements) stmt(statement, status);
		return;
	}
	emit(status, `__async_enter(${expr(node.timeout, status)});`);
	emit(status, "try {");
	status.indent += 1;
	for (const statement of node.statements) stmt(statement, status);
	status.indent -= 1;
	emit(status, "} finally {");
	status.indent += 1;
	emit(status, "__async_leave();");
	status.indent -= 1;
	emit(status, "}");
}

function build_nursery(node: AsyncBlockNode, status: BuildStatus): void {
	if (!node.nursery_name) return;
	// The checker registers the nursery as a value; the build phase owns its
	// storage (the native backends emit a `Nursery` local here too).
	emit(status, `let ${js_name(node.nursery_name)} = {};`);
}
