import type { RefNullableArg } from "../../build_common/wrap_ref_nullables.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import build_node from "../build_node.ts";
import { build_nullable_has } from "../build_operation_node.ts";
import type BuildStatus from "../BuildStatus.ts";
import { c_return_type } from "./closure.ts";
import { begin_code_scratch, end_code_scratch } from "./code_scratch.ts";

/**
 * Build a call with `ref T?` arguments whose null flag is a variable of its
 * own (see wrap_ref_nullables): each is copied into a wrapper struct, whose
 * address the callee takes, and back once the call returns.
 */
export function with_ref_nullable_args(
	args: BaseNode[],
	stamps: RefNullableArg[] | undefined,
	return_type: Type | undefined,
	status: BuildStatus,
	build_call: () => void,
): void {
	if (!stamps?.length) {
		build_call();
		return;
	}
	const ret_c = c_return_type(return_type, status);
	const slots: { temp: string; value: string; has: string }[] = [];
	const originals = [...args];
	status.code += `({ `;
	for (const { index, param } of stamps) {
		const arg = args[index];
		const saved = begin_code_scratch(status);
		build_node(arg, status);
		const value = end_code_scratch(status, saved);
		const has = build_nullable_has(arg, status);
		const temp = `_ref_opt_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		status.code += `struct ${param.null_wrapper} ${temp} = {0}; `;
		status.code += `if (${has}) { ${temp}.value = ${value}; ${temp}.value_has = 1; } `;
		slots.push({ temp, value, has });
		args[index] = new ValueNode(arg.start, temp, new Type(param.null_wrapper!));
	}
	const ret = ret_c && ret_c !== "void" ? `${slots[0].temp}_ret` : undefined;
	if (ret) status.code += `${ret_c} ${ret} = `;
	build_call();
	status.code += `; `;
	for (const { temp, value, has } of slots) {
		status.code += `${value} = ${temp}.value; ${has} = ${temp}.value_has; `;
	}
	status.code += `${ret ?? ""}; })`;
	args.splice(0, args.length, ...originals);
}
