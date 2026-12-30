import type TodoNode from "../nodes/TodoNode.ts";
import { emit, panic_call } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";

/** `todo("…")` — same runtime contract as panic. */
export default function build_todo_node(node: TodoNode, status: BuildStatus): void {
	const message = node.message ? `todo: ${node.message}` : "todo";
	emit(status, panic_call(message, node.start, status));
}
