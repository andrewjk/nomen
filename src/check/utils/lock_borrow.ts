import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import type CheckStatus from "../CheckStatus.ts";
import type StackValue from "../StackValue.ts";

/**
 * The `with` block depth a value borrows into, when it is rooted at a `with`
 * binding (or a `ref`/`view` local taken from one): `q`, `q.items`,
 * `q.at(0)`. Such a value points into the locked value, so it may not
 * outlive the block — the lock is released at its end.
 */
export function lock_root_of(
	node: BaseNode | undefined,
	status: CheckStatus,
): StackValue | undefined {
	const root = root_value(node, status);
	return root?.lock_depth !== undefined ? root : undefined;
}

/** The variable an access chain (`a.b.c(…).d`) is rooted at. */
function root_value(node: BaseNode | undefined, status: CheckStatus): StackValue | undefined {
	let n = node;
	while (n) {
		if (n.node_type === "access") {
			n = (n as AccessNode).target;
			continue;
		}
		if (n.node_type === "value") {
			const name = (n as ValueNode).value;
			return status.values.findLast((v) => v.name === name);
		}
		return undefined;
	}
	return undefined;
}

/** The message for a borrow of a locked value leaving its `with` block. */
export function lock_escape_message(name: string, how: string): string {
	return `'${name}' borrows the value a 'with' block holds — it can't ${how}, because the lock is released when the block ends (copy what you need out instead)`;
}
