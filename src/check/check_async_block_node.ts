import AsyncBlockNode from "../nodes/AsyncBlockNode.ts";
import Type from "../nodes/Type.ts";
import check_block_node from "./check_block_node.ts";
import check_node from "./check_node.ts";
import type CheckStatus from "./CheckStatus.ts";
import { merge_borrows } from "./utils/borrow_edges.ts";
import clone_status from "./utils/clone_status.ts";
import { forget_globals_after_wait } from "./utils/global_facts.ts";

/**
 * Check an `async { ... }` nursery block.
 *
 * If the block names its nursery (`async nursery { }` or
 * `async pool = Nursery(opts) { }`), a `Nursery`-typed variable of that name is
 * declared in the block's scope — it is the capability passed to functions that
 * spawn into this nursery and the receiver of `name.spawn(fn(args))`.
 *
 * If a timeout expression is present, it is type-checked (must resolve to an
 * integer type).
 */
export default function check_async_block_node(node: AsyncBlockNode, status: CheckStatus) {
	const block_status = clone_status(status);
	block_status.nursery_depth = (status.nursery_depth ?? 0) + 1;
	// Record the body's scope depth: locals declared directly in the block
	// sit at this depth, and the join at the closing brace runs at it — the
	// bound the spawn-argument root rule checks against (spawn_region.ts).
	block_status.nursery_scope_depths = [
		...(status.nursery_scope_depths ?? []),
		status.scope_depth + 1,
	];
	block_status.locks_held_by_async = status.with_targets?.slice();
	// The R3 freeze frame: borrowed roots are const from their construction
	// until this block exits. The frame rides the block's cloned status, so
	// it is discarded at the brace — the enclosing scope never sees it.
	block_status.nursery_frozen_roots = [
		...(status.nursery_frozen_roots ?? []),
		{ block: node, lends: [] },
	];
	if (node.nursery_name) {
		block_status.values.push({
			// The nursery is a mutable capability: tasks are spawned into it
			// (pool.spawn) and it is borrowed (ref pool) by functions that
			// spawn on the caller's behalf, so it must be a `var`, not `const`.
			declaration: "var",
			name: node.nursery_name,
			type: new Type("Nursery"),
			is_set: true,
			start: node.start,
			decl_depth: block_status.scope_depth + 1,
		});
	}
	if (node.timeout) {
		check_node(node.timeout, block_status);
	}
	check_block_node(node, block_status);
	merge_borrows(status, [block_status]);
	forget_globals_after_wait(status);
}
