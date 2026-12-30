import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import { specialization_key } from "../nodes/FunctionNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type RootNode from "../nodes/RootNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import { emit, stmt } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";

/**
 * Emit the program: every non-library root statement in order, then the
 * entry-point call. The System library's own declarations are skipped — the
 * JS runtime provides the supported slice of its surface (Console, Format,
 * the string/array builtins), and anything else fails loudly at the call
 * site.
 */
export default function build_root_node(root: RootNode, status: BuildStatus): void {
	collect_nested_specializations(root, status);
	let main: FunctionNode | undefined;
	// A variable's value may use a type declared below it, or one the checker added
	// (`_Wrap_int_opt`), so the types come first.
	const types = root.statements.filter(is_type);
	// So may code that runs before a constant is reached (check/utils/global_order.ts).
	const ready = (root.ready_globals ?? []).filter((s) => root.statements.includes(s));
	const rest = root.statements.filter((s) => !is_type(s) && !ready.includes(s));
	for (const statement of [...types, ...ready, ...rest]) {
		if (is_library(statement)) {
			// Library file-scope constants (e.g. the regex engine's opcode
			// numbers) are plain values any lowered body may reference —
			// emit them into the library section (top-level `const` is
			// initialized before `main()` runs).
			if (
				statement.node_type === "declare" &&
				(statement as unknown as { declaration?: string }).declaration === "const"
			) {
				const outer_code = status.code;
				const outer_indent = status.indent;
				status.code = "";
				status.indent = 0;
				stmt(statement, status);
				status.library_code += status.code;
				status.code = outer_code;
				status.indent = outer_indent;
			}
			continue;
		}
		if (statement.node_type === "import") continue;
		if (is_nested_specialization(statement, status)) continue;
		if (statement.node_type === "func" && (statement as FunctionNode).name === "main") {
			main = statement as FunctionNode;
		}
		stmt(statement, status);
	}

	for (const text of status.local_structs?.values() ?? []) {
		for (const line of text.split("\n")) emit(status, line);
	}
	const args = main && main.params.length > 0 ? "(__init())" : "()";
	emit(status, `main${args};`);
}

function is_type(node: BaseNode): boolean {
	return ["struct", "enum", "trait", "bitset"].includes(node.node_type);
}

function is_library(node: BaseNode): boolean {
	return (node as unknown as { is_library?: boolean }).is_library === true;
}

/**
 * A user specialization of a generic declared INSIDE a function body (every
 * generic in a script's implicit `main`) is appended to the root by the
 * checker, but the generic's scope — the function's local structs and
 * functions, nested in it on JS — is where its body resolves. Defer such
 * clones to build_function_node, which emits them beside their generic.
 */
function collect_nested_specializations(root: RootNode, status: BuildStatus): void {
	const nested = new Set<string>();
	const nested_structs = new Set<string>();
	const visit = (node: BaseNode, depth: number): void => {
		if (node.node_type === "func") {
			const func = node as FunctionNode;
			if (func.is_generic && depth > 0) nested.add(specialization_key(func));
			for (const child of child_nodes(node)) visit(child, depth + 1);
			return;
		}
		if (node.node_type === "struct" && depth > 0 && (node as StructNode).is_generic) {
			nested_structs.add((node as StructNode).name);
		}
		for (const child of child_nodes(node)) visit(child, depth);
	};
	for (const statement of root.statements) {
		if (!is_library(statement)) visit(statement, 0);
	}
	if (nested_structs.size) {
		status.nested_struct_specializations = new Map();
		for (const statement of root.statements) {
			if (statement.node_type !== "struct" || is_library(statement)) continue;
			const template = (statement as StructNode).generic_name;
			if (!template || !nested_structs.has(template)) continue;
			const list = status.nested_struct_specializations.get(template) ?? [];
			list.push(statement as StructNode);
			status.nested_struct_specializations.set(template, list);
		}
	}
	if (nested.size === 0) return;
	status.nested_specializations = new Map();
	for (const statement of root.statements) {
		if (statement.node_type !== "func" || is_library(statement)) continue;
		const key = (statement as FunctionNode).specialization_of;
		if (!key || !nested.has(key)) continue;
		const list = status.nested_specializations.get(key) ?? [];
		list.push(statement as FunctionNode);
		status.nested_specializations.set(key, list);
	}
}

function is_nested_specialization(node: BaseNode, status: BuildStatus): boolean {
	if (node.node_type === "struct") {
		const template = (node as StructNode).generic_name;
		return (
			!!template &&
			!!status.nested_struct_specializations?.get(template)?.includes(node as StructNode)
		);
	}
	const key = node.node_type === "func" ? (node as FunctionNode).specialization_of : undefined;
	return !!key && !!status.nested_specializations?.get(key)?.includes(node as FunctionNode);
}
