import type AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";

/** A variable or a field read (`a`, `h.xs`, `h.inner.xs`). */
export default function is_place(node: BaseNode): boolean {
	if (node.node_type === "value") return /^[A-Za-z_]\w*$/.test((node as ValueNode).value);
	if (node.node_type !== "access") return false;
	const access = node as AccessNode;
	return access.access.node_type === "access_field" && is_place(access.target);
}
