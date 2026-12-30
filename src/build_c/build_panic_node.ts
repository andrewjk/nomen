import PanicNode from "../nodes/PanicNode.ts";
import type BuildStatus from "./BuildStatus.ts";
import panic_code from "./utils/panic_code.ts";

export default function build_panic_node(node: PanicNode, status: BuildStatus) {
	// TODO: Unwind etc
	status.code += panic_code(node.message, node.start, status);
}
