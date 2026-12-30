import { is_branch_expression } from "../../build_common/branching_join.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type DeclarationNode from "../../nodes/DeclarationNode.ts";
import type ValueNode from "../../nodes/ValueNode.ts";
import build_node from "../build_node.ts";
import { build_string_append } from "../build_operation_node.ts";
import type BuildStatus from "../BuildStatus.ts";
import c_function_name from "./c_function_name.ts";

/**
 * Root `var string` globals. Their storage is a file-scope fat pair plus an
 * owns flag (`_nm_owns_<name>`): every function can read and assign them, an
 * assignment frees the displaced value when the global owned it, and main's
 * exit frees the final one. A literal is stored as its rodata pair
 * (unowned); a fresh value (a call, a concatenation) is owned as-is; any
 * other value (a variable, a field) is copied so the global owns its bytes.
 * `null` is the unowned zero pair.
 */
export function is_string_global_decl(decl: DeclarationNode): boolean {
	return (
		decl.declaration === "var" &&
		decl.type?.name === "string" &&
		!decl.type.is_array &&
		!decl.type.is_view
	);
}

export function string_global_owns_flag(name: string): string {
	return `_nm_owns_${name}`;
}

/** (The audit runtime's wrapper isn't linked into an ordinary build.) */
export function free_function(status: BuildStatus): string {
	return status.audit ? "nomen_free_wrap" : "nomen_free";
}

export function declare_string_global(name: string, status: BuildStatus): void {
	const c_name = c_function_name(name);
	status.headers += `nomen_string ${c_name} = { 0, 0 };\n`;
	status.headers += `unsigned char ${string_global_owns_flag(name)} = 0;\n`;
	if (!status.string_globals) status.string_globals = new Set();
	status.string_globals.add(name);
}

function is_null(value: BaseNode): boolean {
	return value.node_type === "value" && (value as ValueNode).value === "null";
}

type Ownership = "literal" | "fresh" | "copy";

function value_ownership(value: BaseNode): Ownership {
	if (value.node_type === "value") {
		const text = (value as ValueNode).value ?? "";
		return text.startsWith('"') || is_null(value) ? "literal" : "copy";
	}
	if (value.node_type === "func_call" || value.node_type === "op") return "fresh";
	if (value.node_type === "access") {
		const access = (value as unknown as { access?: { node_type?: string } }).access;
		return access?.node_type === "access_func" ? "fresh" : "copy";
	}
	return "copy";
}

/** Store `value` into the string global `name` (declaration or assignment). */
export function emit_string_global_store(
	name: string,
	value: BaseNode,
	status: BuildStatus,
	emit_value: (value: BaseNode) => void = (v) => build_node(v, status),
): void {
	const c_name = c_function_name(name);
	const flag = string_global_owns_flag(name);
	const own = `if (!${flag}) { ${c_name} = nomen_str_dup(${c_name}); ${flag} = 1; }\n`;
	if (build_string_append(value, c_name, status, own)) return;
	const ownership = value_ownership(value);
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const temp = `_nm_g_${id}`;
	if (is_branch_expression(value)) {
		// Statements in C: each branch assigns the temp a copy of its own.
		status.code += `{ nomen_string ${temp} = {0};\n`;
		const old_return_assign = status.return_assign;
		const old_join_owned = status.join_needs_owned_string;
		status.return_assign = temp;
		status.join_needs_owned_string = true;
		emit_value(value);
		status.join_needs_owned_string = old_join_owned;
		status.return_assign = old_return_assign;
	} else {
		status.code += `{ nomen_string ${temp} = `;
		if (ownership === "copy") status.code += `nomen_str_dup(`;
		if (is_null(value)) status.code += `(nomen_string){ 0, 0 }`;
		else emit_value(value);
		if (ownership === "copy") status.code += `)`;
		status.code += `;\n`;
	}
	status.code += `if (${flag}) { ${free_function(status)}(${c_name}.ptr); }\n`;
	status.code += `${c_name} = ${temp};\n${flag} = ${ownership === "literal" ? 0 : 1};\n}\n`;
}

/** Main's exit: free each string global's final value when it owns it. */
export function emit_string_global_frees(status: BuildStatus): void {
	for (const name of status.string_globals ?? []) {
		const flag = string_global_owns_flag(name);
		status.code += `if (${flag}) { ${free_function(status)}(${c_function_name(name)}.ptr); ${flag} = 0; }\n`;
	}
}
