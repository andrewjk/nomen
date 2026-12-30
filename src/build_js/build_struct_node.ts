import { mono_type_name } from "../build_common/mono_name.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type TraitNode from "../nodes/TraitNode.ts";
import Type from "../nodes/Type.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import { boxed_param_signature, emit_ref_prologue } from "./build_function_node.ts";
import { emit, emit_function_statements, expr } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { library_base_name } from "./library.ts";
import {
	init_body_label,
	init_label,
	js_name,
	method_label,
	type_label,
	user_method_label,
} from "./names.ts";
import { copy_if_value_struct } from "./types.ts";

/**
 * Emit a user struct: a constructor factory plus its methods.
 *
 *  - `P(a, b)` → `P_init(a, b)` returning a plain object `{ field: value }`
 *    (fields in declaration order; declared defaults become JS defaults);
 *  - `p.bump(x)` → `P_bump(p, x)` — `self` is the first JS parameter;
 *  - `#init`/`#destroy`/other `#`-named synthesized members are not emitted:
 *    construction is the factory, and the GC replaces destroy.
 */
export default function build_struct_node(node: StructNode, status: BuildStatus): void {
	if (node.is_generic) {
		// A nested generic's instantiations take its place (and its scope:
		// their methods call the function's nested functions).
		for (const mono of status.nested_struct_specializations?.get(node.name) ?? []) {
			build_struct_node(mono, status);
		}
		return;
	}

	const fields = node.fields.filter((f) => !!f.name);
	// Positional arguments fill the REQUIRED fields only (SPEC, struct
	// literals: "required fields are set positionally by the constructor
	// call"); a defaulted field takes its default.
	const params = fields
		.filter((field: DeclarationNode) => !field.value)
		.map((field: DeclarationNode) => js_name(field.name));
	const defaults = fields
		.filter((field: DeclarationNode) => !!field.value)
		.map(
			(field: DeclarationNode) =>
				`const ${js_name(field.name)} = ${copy_if_value_struct(
					expr(field.value!, status),
					undefined,
					status,
				)};`,
		);
	// `$type` is the runtime method table (trait dispatch): a value knows its
	// concrete struct, so a trait-typed call site can find the method.
	const properties = [`$type: ${type_label(node.name)}`].concat(
		fields.map(
			(field: DeclarationNode) =>
				`${field.name}: ${copy_if_value_struct(js_name(field.name), field.type?.name, status)}`,
		),
	);

	emit(status, `function ${init_label(node.name)}(${params.join(", ")}) {`);
	status.indent += 1;
	for (const line of defaults) emit(status, line);
	emit(status, `return { ${properties.join(", ")} };`);
	status.indent -= 1;
	emit(status, "}");

	const labels = [init_label(node.name), type_label(node.name)];
	const methods: string[] = [];
	// The method table is keyed by source name (trait dispatch): an overloaded
	// name keeps its first overload there; direct calls use the mangled label.
	const table_names = new Set<string>();
	for (const func of node.functions) {
		if (!func.has_body || func.is_generic) continue;
		if (func.name.startsWith("#")) continue;
		emit_method(node, func, status);
		labels.push(user_method_label(node, func));
		if (table_names.has(func.name)) continue;
		table_names.add(func.name);
		methods.push(`${js_name(func.name)}: ${user_method_label(node, func)}`);
	}
	for (const [name, label] of trait_defaults(node.traits, status)) {
		if (!table_names.has(name)) methods.push(`${js_name(name)}: ${label}`);
	}
	emit(status, `const ${type_label(node.name)} = { ${methods.join(", ")} };`);

	// `#init` bodies run from the constructor IIFE (see init_body_label); they
	// are not part of the method table.
	node.functions
		.filter((func) => func.name === "#init" && func.has_body && !func.is_generic)
		.forEach((func, index) => {
			emit_method(node, func, status, init_body_label(node.name, index));
			labels.push(init_body_label(node.name, index));
		});
	if (status.indent > 0) publish_local_struct(node.name, [...new Set(labels)], status);
}

/**
 * A struct declared in a function is out of reach of module-level code, which is where a
 * generic made for it goes (`json_decode_into<Item>`). The function hands its struct's
 * functions to module-level variables of the same names.
 */
function publish_local_struct(name: string, labels: string[], status: BuildStatus): void {
	const setter = `__publish_${init_label(name)}`;
	emit(status, `${setter}(${labels.join(", ")});`);
	const values = labels.map((_, i) => `v${i}`);
	(status.local_structs ??= new Map()).set(
		setter,
		`var ${labels.join(", ")};\nfunction ${setter}(${values.join(", ")}) { ${labels.map((l, i) => `${l} = v${i};`).join(" ")} }`,
	);
}

/** Emit the methods a trait gives a body: every type that has the trait and
 *  doesn't write its own shares them, since they call the rest through `self`. */
export function build_trait_defaults(trait: TraitNode, status: BuildStatus): void {
	for (const func of default_methods(trait)) {
		emit_method(undefined, func, status, method_label(trait.name, func.name));
	}
}

/** The name and label of each method that `traits` give a body. */
export function trait_defaults(traits: string[], status: BuildStatus): [string, string][] {
	return traits.flatMap((name) => {
		const trait = status.traits.find((t) => t.name === name);
		if (!trait) return [];
		return default_methods(trait).map((f): [string, string] => [
			f.name,
			method_label(trait.name, f.name),
		]);
	});
}

/** (A generic trait's are copied to each type that has it.) */
export function default_methods(trait: TraitNode): FunctionNode[] {
	if (trait.is_library || trait.type_params.length) return [];
	return trait.functions.filter((f) => f.has_body && !f.is_generic && !f.name.startsWith("#"));
}

function emit_method(
	struct: StructNode | undefined,
	func: FunctionNode,
	status: BuildStatus,
	label?: string,
): void {
	const old_ref_params = status.ref_params;
	// Slot aliases (`ref v = xs.at(i)`) name the temps of the body that
	// declared them: another function's body must not read them.
	const old_slot_aliases = status.slot_aliases;
	status.ref_params = new Set();
	status.slot_aliases = undefined;
	const params = func.params.map((param) => boxed_param_signature(param, status)).join(", ");
	emit(status, `function ${label ?? user_method_label(struct!, func)}(${params}) {`);
	status.indent += 1;
	for (const param of func.params) emit_ref_prologue(param, status);
	emit_function_statements(func.statements, status, func);
	status.indent -= 1;
	emit(status, "}");
	status.ref_params = old_ref_params;
	status.slot_aliases = old_slot_aliases;
}

/** The literal for a freshly-constructed struct before its `#init` runs:
 *  declared field defaults, or the type's zero value. */
export function struct_zero_object(
	struct: StructNode,
	status: BuildStatus,
	include_type = true,
): string {
	const parts = include_type ? [`$type: ${type_label(struct.name)}`] : [];
	for (const field of struct.fields) {
		if (!field.name) continue;
		const value = field.value
			? copy_if_value_struct(expr(field.value, status), field.type?.name, status)
			: field.type?.is_nullable && !field.type.is_array
				? "null"
				: zero_value(field.type?.name ?? "");
		parts.push(`${field.name}: ${value}`);
	}
	return `{ ${parts.join(", ")} }`;
}

/** The same object with its `#init` body applied. Emited at the constructor
 *  call site (the checker resolved which overload runs). */
export function struct_init_expression(
	struct: StructNode,
	init_index: number,
	args: string[],
	status: BuildStatus,
): string {
	const args_text = args.length ? `, ${args.join(", ")}` : "";
	return `(() => { const __self = ${struct_zero_object(struct, status)}; ${init_body_label(
		struct.name,
		init_index,
	)}(__self${args_text}); return __self; })()`;
}

const EMPTY: Record<string, string> = {
	List: "[]",
	StableList: "[]",
	Map: "new __VMap()",
	Set: "new __VSet()",
};

/** A value whose memory is all zeros on the native backends: a struct's declared
 *  defaults don't apply, and an enum is its first case. */
export function zeroed_value(type: Type | undefined, status: BuildStatus): string {
	if (!type?.name || type.is_nullable || type.is_nullable_array) return "null";
	if (type.is_array) {
		const length =
			type.length?.node_type === "value" ? (type.length as ValueNode).value : undefined;
		if (type.elem || !length || !/^\d+$/.test(length)) return "[]";
		return `Array.from({ length: ${length} }, () => (${zeroed_value(new Type(type.name), status)}))`;
	}
	const name = mono_type_name(type);
	const container = EMPTY[library_base_name(name) ?? ""];
	if (container) return container;
	if (status.bitsets.some((b) => b.name === name)) return "0n";
	const fields = (list: { name: string; type: Type }[]) =>
		list.filter((f) => f.name).map((f) => `${f.name}: ${zeroed_value(f.type, status)}`);
	const enum_node = status.enums.find((e) => e.name === name);
	if (enum_node) return `{ ${["$tag: 0", ...fields(enum_node.cases[0].params)].join(", ")} }`;
	const struct = status.structs.find(
		(s) => s.name === name && !s.is_simple_type && !s.is_class && !s.is_generic,
	);
	if (!struct) return zero_value(name);
	return `{ ${[`$type: ${type_label(name)}`, ...fields(struct.fields)].join(", ")} }`;
}

function zero_value(type_name: string): string {
	switch (type_name) {
		case "float":
		case "float32":
		case "float64":
			return "0";
		case "bool":
			return "false";
		case "char":
			return '"\\u0000"';
		case "string":
			return '""';
		case "":
			return "undefined";
		default:
			if (type_name.startsWith("int") || type_name.startsWith("uint")) return "0n";
			return "null";
	}
}
