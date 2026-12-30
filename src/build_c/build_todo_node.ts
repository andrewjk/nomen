import TodoNode from "../nodes/TodoNode.ts";
import type BuildStatus from "./BuildStatus.ts";
import panic_code from "./utils/panic_code.ts";

export default function build_todo_node(node: TodoNode, status: BuildStatus) {
	// TODO: Unwind etc
	status.code += panic_code(node.message, node.start, status);
}
