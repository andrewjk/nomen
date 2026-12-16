import type BuildStatus from "../../build_c/BuildStatus.ts";
import { tuple_helper } from "../../build_common/tuple_helpers.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type StructNode from "../../nodes/StructNode.ts";
import { emit_free, emit_strdup } from "./audit.ts";
import { emit_enum_payload_frees_at, emit_enum_payload_strdups_at } from "./auto_destroy.ts";
import { emit_asm } from "./code_buffer.ts";
import { get_field_offset } from "./struct_layout.ts";

/**
 * Callable payload helpers for a `mv enum` that a generic raw body carries by
 * bytes (Channel's queue nodes). The backend otherwise emits an enum's payload
 * teardown and deep copy inline per site, so a raw body has nothing to `bl`;
 * these are the aarch64 counterparts of C's `<E>_free_payloads` and `<E>_copy`.
 * Both work IN PLACE on the enum at x0:
 *
 * - `nomen_enum_free_<E>`: free the active case's owned payloads.
 * - `nomen_enum_copy_<E>`: replace the active case's owned payloads with
 *   independent copies (the source keeps its own).
 *
 * Emitted on demand: the monomorphizer writes the symbols into a raw body
 * (`T_enum_free` / `T_enum_copy`) only for an owning enum, and this scan
 * emits each referenced helper once per translation unit.
 */
export function emit_enum_payload_helpers_for(node: StructNode, status: BuildStatus): void {
	const wanted = new Set<string>();
	for (const func of node.functions) {
		for (const stmt of func.statements ?? []) collect_helper_refs(stmt, wanted);
	}
	if (!wanted.size) return;
	const emitted = (status.enum_payload_helpers ??= new Set<string>());
	for (const label of wanted) {
		if (emitted.has(label)) continue;
		emitted.add(label);
		const tuple = tuple_helper(label, status);
		if (tuple) {
			emit_tuple_helper(label, tuple, status);
			continue;
		}
		const is_free = label.startsWith("nomen_enum_free_");
		const enum_name = label.substring(
			is_free ? "nomen_enum_free_".length : "nomen_enum_copy_".length,
		);
		emit_asm(status, `.p2align 2\n`);
		emit_asm(status, `${label}:\n`);
		emit_asm(status, `stp x29, x30, [sp, #-16]!\n`);
		emit_asm(status, `mov x29, sp\n`);
		emit_asm(status, `stp x19, x20, [sp, #-16]!\n`);
		emit_asm(status, `mov x19, x0\n`);
		if (is_free) {
			emit_enum_payload_frees_at(status, enum_name, "x19");
		} else {
			emit_enum_payload_strdups_at(status, enum_name, "x19");
		}
		emit_asm(status, `ldp x19, x20, [sp], #16\n`);
		emit_asm(status, `ldp x29, x30, [sp], #16\n`);
		emit_asm(status, `ret\n`);
	}
}

const HELPER_REF = /\bnomen_(?:enum_(?:free|copy)|tuple_(?:copy|free))_\w+/g;

/** A tuple string helper (build_common/tuple_helpers.ts), in place on x0. */
function emit_tuple_helper(
	label: string,
	tuple: { copy: boolean; tuple: string; fields: string[] },
	status: BuildStatus,
): void {
	emit_asm(status, `.p2align 2\n`);
	emit_asm(status, `${label}:\n`);
	emit_asm(status, `stp x29, x30, [sp, #-16]!\n`);
	emit_asm(status, `mov x29, sp\n`);
	emit_asm(status, `stp x19, x20, [sp, #-16]!\n`);
	emit_asm(status, `mov x19, x0\n`);
	for (const f of tuple.fields) {
		const off = get_field_offset(tuple.tuple, f, status);
		if (tuple.copy) {
			emit_asm(status, `ldp x0, x1, [x19, #${off}]\n`);
			emit_strdup(status);
			emit_asm(status, `\nstp x0, x1, [x19, #${off}]\n`);
		} else {
			emit_asm(status, `ldr x0, [x19, #${off}]\n`);
			emit_free(status);
			emit_asm(status, `\n`);
		}
	}
	emit_asm(status, `ldp x19, x20, [sp], #16\n`);
	emit_asm(status, `ldp x29, x30, [sp], #16\n`);
	emit_asm(status, `ret\n`);
}

function collect_helper_refs(node: BaseNode | undefined, out: Set<string>): void {
	if (!node || typeof node !== "object") return;
	if ((node as { node_type?: string }).node_type === "raw") {
		const raw = (node as { value?: unknown }).value;
		if (typeof raw === "string") {
			for (const m of raw.matchAll(HELPER_REF)) out.add(m[0]);
		}
		return;
	}
	for (const key of Object.keys(node as unknown as Record<string, unknown>)) {
		if (key === "parent" || key === "scope") continue;
		const v = (node as unknown as Record<string, unknown>)[key];
		if (Array.isArray(v)) {
			for (const item of v) collect_helper_refs(item as BaseNode, out);
		} else if (v && typeof v === "object" && "node_type" in v) {
			collect_helper_refs(v as BaseNode, out);
		}
	}
}
