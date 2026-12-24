import ref_string_restores from "../../build_common/ref_string_restores.ts";
import { ref_string_slot_plan } from "../../build_common/ref_string_slot.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type Type from "../../nodes/Type.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import build_node from "../build_node.ts";
import type BuildStatus from "../BuildStatus.ts";
import c_function_name from "./c_function_name.ts";
import { c_return_type } from "./closure.ts";
import { begin_code_scratch, end_code_scratch } from "./code_scratch.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * Build a call whose `ref string` arguments the callee may give new strings,
 * then free the ones it replaced: the callee sees only a `nomen_string *`,
 * and leaves the string it was passed to the caller. A forwarded `ref`
 * parameter's string is freed unless it is the one this function was passed.
 */
export function with_ref_string_args(
	args: BaseNode[],
	ref_indices: number[] | undefined,
	return_type: Type | undefined,
	status: BuildStatus,
	build_call: () => void,
): void {
	const slots: { temp: string; lvalue: string; entry?: string }[] = [];
	for (const i of ref_indices ?? []) {
		const arg = args[i];
		const type = arg && type_from_value_node(arg);
		if (type?.name !== "string" || type.is_view || type.is_array) continue;
		const name = arg.node_type === "value" ? c_function_name((arg as ValueNode).value) : undefined;
		const entry = name ? status.ref_string_entries?.get(name) : undefined;
		if (!entry && !owns_slot(arg, name, status)) continue;
		const saved = begin_code_scratch(status);
		build_node(arg, status);
		const lvalue = `(${end_code_scratch(status, saved)})`;
		const id = (status.label_counter = (status.label_counter ?? 0) + 1);
		slots.push({ temp: `_ref_old_${id}`, lvalue, entry: entry as string | undefined });
	}
	if (!slots.length) {
		build_call();
		return;
	}
	const ret_c = c_return_type(return_type, status);
	const ret = ret_c && ret_c !== "void" ? `_ref_ret_${slots[0].temp}` : undefined;
	status.code += `({ `;
	for (const s of slots) status.code += `nomen_string ${s.temp} = ${s.lvalue}; `;
	if (ret) status.code += `${ret_c} ${ret} = `;
	build_call();
	status.code += `; `;
	for (const s of slots) {
		const own = s.entry ? ` && ${s.temp}.ptr != ${s.entry}` : "";
		status.code += `if (${s.lvalue}.ptr != ${s.temp}.ptr${own}) { free(${s.temp}.ptr); } `;
	}
	// (The semicolon is required: a statement expression's value is its last
	// expression statement.)
	status.code += `${ret ?? ""}; })`;
}

function owns_slot(arg: BaseNode, name: string | undefined, status: BuildStatus): boolean {
	// A `for ref` item or an element borrow: the container owns the string.
	if (name && (status.loop_ref_borrow_items?.has(name) || status.ref_slot_vars?.has(name))) {
		return true;
	}
	const kind = ref_string_slot_plan(arg, status, true)?.kind;
	return kind === "owned_local" || kind === "owned_field";
}

/**
 * At the start of a body: keep the pointer each `ref string` parameter was
 * passed with, where the body may store to it more than once. Returns what
 * puts the enclosing body's back.
 */
export function begin_ref_string_entries(func: FunctionNode, status: BuildStatus): () => void {
	const enclosing = status.ref_string_entries;
	status.ref_string_entries = new Map();
	for (const name of ref_string_restores(func)) {
		const c_name = c_function_name(name);
		status.ref_string_entries.set(c_name, `_entry_${c_name}`);
		status.code += `char *_entry_${c_name} = ${c_name}->ptr;\n`;
	}
	return () => {
		status.ref_string_entries = enclosing;
	};
}
