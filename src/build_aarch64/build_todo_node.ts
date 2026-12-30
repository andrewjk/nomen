import type BuildStatus from "../build_c/BuildStatus.ts";
import TodoNode from "../nodes/TodoNode.ts";
import emit_panic from "./utils/emit_panic.ts";

export default function build_todo_node(node: TodoNode, status: BuildStatus) {
	emit_panic(status, node.message, node.start);
}
