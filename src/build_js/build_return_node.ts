import type ReturnNode from "../nodes/ReturnNode.ts";
import { emit, expr } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { enum_case_value } from "./enums.ts";
import { copy_for_owner, stamped_type } from "./types.ts";

/** Emit a return statement. */
export default function build_return_node(node: ReturnNode, status: BuildStatus): void {
	// Inside a value branch's IIFE a plain `return` would only leave the
	// IIFE: throw to the enclosing function (emit_function_statements).
	const nonlocal = (status.value_iife_depth ?? 0) > (status.function_iife_base ?? 0);
	if (nonlocal) status.nonlocal_return_used = true;
	const keyword = (value: string) =>
		nonlocal ? `throw new __NomenReturn(${value});` : `return ${value};`;
	// A unit-result function (`out ! E`) succeeds with a bare `return` — the
	// checker appends one for the fall-through — and with `return <value>`,
	// whose value is evaluated and discarded (`unit_discard`). Both return
	// the ok case, which callers' matches read the tag of.
	const unit_enum = node.type?.name
		? status.enums.find((e) => e.name === node.type!.name && e.template_name === "UnitResult")
		: undefined;
	if (unit_enum && (!node.value || node.unit_discard)) {
		if (node.value) emit(status, `${expr(node.value, status)};`);
		const ok_index = unit_enum.cases.findIndex((c) => c.name === "ok");
		emit(status, keyword(enum_case_value(unit_enum, ok_index, [], status)));
		return;
	}
	if (node.value) {
		// A returned struct is a fresh copy (the callee's binding stays valid).
		const value = expr(node.value, status);
		emit(
			status,
			keyword(copy_for_owner(value, node.value, stamped_type(node.value)?.name, status)),
		);
	} else {
		const value = status.unit_result_fn ? "({ $tag: 0 })" : "undefined";
		emit(status, nonlocal ? `throw new __NomenReturn(${value});` : `return ${value};`);
	}
}
