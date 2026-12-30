import type BuildStatus from "../build_c/BuildStatus.ts";
import PanicNode from "../nodes/PanicNode.ts";
import emit_panic from "./utils/emit_panic.ts";

export default function build_panic_node(node: PanicNode, status: BuildStatus) {
	emit_panic(status, node.message, node.start);
}
