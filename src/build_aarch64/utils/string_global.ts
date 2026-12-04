import type BuildStatus from "../../build_c/BuildStatus.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import { emit_asm } from "./code_buffer.ts";
import { emit_free_string_ptr, emit_strdup_string } from "./string_pair.ts";

/**
 * Root `var string` globals (aarch64): module storage holds the 16-byte fat
 * pair, and `_nm_owns_<name>` (a data quad) records whether the global owns
 * its bytes. Every store frees the displaced value when owned; main's exit
 * frees the final one. A literal is stored unowned; a fresh heap result
 * (`last_result_is_heap`) is owned as-is; anything else is copied.
 */
export function string_global_owns_flag(name: string): string {
	return `_nm_owns_${name}`;
}

/** The data directives for a string global's storage and owns flag. */
export function string_global_storage(name: string): string {
	return `.data\n.p2align 3\n${name}: .space 16\n${string_global_owns_flag(name)}: .quad 0\n.text\n`;
}

/**
 * Store into the string global `name`. `emit_value` leaves the new value's
 * (ptr, len) pair in x0/x1.
 */
export function emit_string_global_store(
	name: string,
	value: BaseNode,
	status: BuildStatus,
	emit_value: () => void,
): void {
	const is_literal =
		value.node_type === "value" && ((value as ValueNode).value ?? "").startsWith('"');
	status.last_result_is_heap = false;
	emit_value();
	if (!status.code.endsWith("\n")) status.code += "\n";
	const owned = !is_literal;
	if (owned && !status.last_result_is_heap) emit_strdup_string(status);
	status.last_result_is_heap = false;
	const flag = string_global_owns_flag(name);
	const skip = `.Lnm_global_keep_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
	emit_asm(status, `adr x9, ${flag}\n`);
	emit_asm(status, `ldr x9, [x9]\n`);
	emit_asm(status, `cbz x9, ${skip}\n`);
	emit_asm(status, `adr x9, ${name}\n`);
	emit_asm(status, `ldr x0, [x9]\n`);
	emit_free_string_ptr(status);
	emit_asm(status, `${skip}:\n`);
	emit_asm(status, `ldp x0, x1, [sp], #16\n`);
	emit_asm(status, `adr x9, ${name}\n`);
	emit_asm(status, `stp x0, x1, [x9]\n`);
	emit_asm(status, `mov x10, #${owned ? 1 : 0}\n`);
	emit_asm(status, `adr x9, ${flag}\n`);
	emit_asm(status, `str x10, [x9]\n`);
}

/** Main's exit: free each string global's final value when it owns it. */
export function emit_string_global_frees(status: BuildStatus): void {
	for (const name of status.string_globals ?? []) {
		const flag = string_global_owns_flag(name);
		const skip = `.Lnm_global_done_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		emit_asm(status, `adr x9, ${flag}\n`);
		emit_asm(status, `ldr x9, [x9]\n`);
		emit_asm(status, `cbz x9, ${skip}\n`);
		emit_asm(status, `adr x9, ${name}\n`);
		emit_asm(status, `ldr x0, [x9]\n`);
		emit_free_string_ptr(status);
		emit_asm(status, `${skip}:\n`);
	}
}
