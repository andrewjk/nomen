import type ReturnNode from "../nodes/ReturnNode.ts";
import { emit, expr } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { copy_for_owner, stamped_type } from "./types.ts";

/** Emit a return statement. */
export default function build_return_node(node: ReturnNode, status: BuildStatus): void {
	// Inside a value branch's IIFE a plain `return` would only leave the
	// IIFE: throw to the enclosing function (emit_function_statements).
	const nonlocal = (status.value_iife_depth ?? 0) > (status.function_iife_base ?? 0);
	if (nonlocal) status.nonlocal_return_used = true;
	const keyword = (value: string) =>
		nonlocal ? `throw new __NomenReturn(${value});` : `return ${value};`;
	if (node.value) {
		// A returned struct is a fresh copy (the callee's binding stays valid).
		const value = expr(node.value, status);
		emit(
			status,
			keyword(copy_for_owner(value, node.value, stamped_type(node.value)?.name, status)),
		);
	} else {
		emit(status, nonlocal ? "throw new __NomenReturn(undefined);" : "return;");
	}
}
