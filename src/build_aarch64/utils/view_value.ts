import type BuildStatus from "../../build_c/BuildStatus.ts";
import { is_view_value } from "../../build_common/view_value.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import build_node from "../build_node.ts";
import { emit_string_malloc } from "./audit.ts";
import { emit_asm, ensure_newline } from "./code_buffer.ts";
import { allocate_stack_space } from "./stack_var.ts";

export { is_view_value };

/**
 * Emit the (ptr, len) pair for a `view string` argument into x0/x1.
 * - A view VALUE (a view local/param's two stack slots, or a view-returning
 *   call that leaves the pair in x0/x1) passes through unchanged.
 * - An owned `string` expression is now ITSELF a fat (ptr, len) value —
 *   borrowing it into a view is the identity: build it and keep both halves
 *   in x0/x1. Ownership stays with the caller.
 */
export function emit_view_string_arg(arg: BaseNode, status: BuildStatus) {
	if (is_view_value(arg, status)) {
		if (arg.node_type === "value") {
			const base = status.stack_offsets?.get((arg as ValueNode).value);
			if (base !== undefined) {
				emit_asm(status, `ldr x0, [x29, #${base}]\n`);
				emit_asm(status, `ldr x1, [x29, #${base + 8}]\n`);
				return;
			}
		}
		build_node(arg, status);
		ensure_newline(status);
		return;
	}
	build_node(arg, status);
	ensure_newline(status);
}

/**
 * Materialize a `view string` into an OWNED heap string. The (ptr, len)
 * pair must be in x0/x1 on entry; on exit x0 holds a malloc'd, null-
 * terminated copy of exactly len bytes (and the caller must reclaim it —
 * set last_result_is_heap / mark the target as a heap string). Mirrors the
 * view `.to_string` builtin sequence.
 */
export function emit_view_materialize_owned(status: BuildStatus) {
	const pair = allocate_stack_space(status, 16, 16);
	emit_asm(status, `stp x0, x1, [x29, #${pair}]\n`);
	emit_asm(status, `add x0, x1, #1\n`); // len+1
	emit_string_malloc(status); // x0 = dst
	emit_asm(status, `ldp x1, x2, [x29, #${pair}]\n`);
	emit_asm(status, `bl _memcpy\n`); // returns dst
	emit_asm(status, `ldr x1, [x29, #${pair + 8}]\n`); // len
	emit_asm(status, `strb wzr, [x0, x1]\n`); // dst[len] = 0
}
