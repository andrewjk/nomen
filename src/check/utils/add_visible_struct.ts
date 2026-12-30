import { clone_structs } from "../../build_common/structs_named.ts";
import type StructNode from "../../nodes/StructNode.ts";
import type CheckStatus from "../CheckStatus.ts";

/** Make a type visible in this scope, but not in the one around it. */
export default function add_visible_struct(struct: StructNode, status: CheckStatus): void {
	if (status.structs_are_borrowed) {
		status.structs = clone_structs(status.structs);
		status.structs_are_borrowed = false;
	}
	status.structs.push(struct);
}
