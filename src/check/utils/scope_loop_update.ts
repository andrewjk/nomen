import collect_allocations from "../../build_common/collect_allocations.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import NestedBlockNode from "../../nodes/NestedBlockNode.ts";
import { hoist_discarded_class_results } from "../check_block_node.ts";
import type CheckStatus from "../CheckStatus.ts";

/**
 * A checked `; update` clause that hoisted temporaries (`x = f(x + 1)`), in a
 * block of its own: they are built, and freed, each time the update runs. On
 * the loop itself they would be built with the condition's, ahead of the body.
 */
export default function scope_loop_update(update: BaseNode, status: CheckStatus): BaseNode {
	if (update.node_type === "block" || !collect_allocations(update).length) return update;
	const block = new NestedBlockNode(update.start, [update]);
	hoist_discarded_class_results(block, status);
	return block;
}
