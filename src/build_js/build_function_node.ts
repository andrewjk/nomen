import { get_built_in_type } from "../built_in_types.ts";
import { specialization_key } from "../nodes/FunctionNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type Type from "../nodes/Type.ts";
import { capture_body, emit, emit_function_statements } from "./build_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { function_label, js_name } from "./names.ts";
import { is_value_struct } from "./types.ts";

/** Emit a free or nested function declaration. */
export default function build_function_node(node: FunctionNode, status: BuildStatus): void {
	if (node.is_generic) {
		// A nested generic's specializations take its place (and its scope).
		for (const spec of status.nested_specializations?.get(specialization_key(node)) ?? []) {
			build_function_node(spec, status);
		}
		return;
	}
	if (node.is_foreign && !node.is_library) {
		// A program's own `foreign func` names a native C symbol, which the
		// JS backend can't reach: calling it fails loudly instead of with a
		// bare ReferenceError.
		emit(
			status,
			`function ${function_label(node)}() { return __unsupported("foreign func ${node.name} (native code is not available on the js backend)"); }`,
		);
		return;
	}
	if (!node.has_body) return;
	const old_ref_params = status.ref_params;
	const old_slot_aliases = status.slot_aliases;
	status.ref_params = new Set();
	status.slot_aliases = undefined;
	const params = node.params.map((param) => boxed_param_signature(param, status)).join(", ");
	emit(status, `function ${function_label(node)}(${params}) {`);
	status.indent += 1;
	for (const param of node.params) emit_ref_prologue(param, status);
	emit_function_statements(node.statements, status, node);
	status.indent -= 1;
	emit(status, "}");
	status.ref_params = old_ref_params;
	status.slot_aliases = old_slot_aliases;
}

/** A `ref` non-self parameter is passed as a box (`{ v }`); the JS parameter
 *  takes the box name and the body's prologue copies the value in. `self` is
 *  already a reference (an object), so a `ref self` receiver passes normally. */
export function boxed_param_signature(
	param: { is_self_param?: boolean; is_ref?: boolean; name: string; type?: { is_ref?: boolean } },
	status: BuildStatus,
): string {
	if (is_ref_param(param)) {
		status.ref_params?.add(js_name(param.name));
		return `__ref_${js_name(param.name)}`;
	}
	return param_signature(param);
}

export function emit_ref_prologue(
	param: { is_self_param?: boolean; is_ref?: boolean; name: string; type?: { is_ref?: boolean } },
	status: BuildStatus,
): void {
	if (is_ref_param(param)) {
		emit(status, `let ${js_name(param.name)} = __ref_${js_name(param.name)}.v;`);
	}
}

/** A JS parameter list entry: `self` keeps its name; every other Nomen name
 *  is sanitized. `ref`/`mv` are compile-time modifiers with no JS analogue. */
export function param_signature(param: { is_self_param?: boolean; name: string }): string {
	return param.is_self_param ? "self" : js_name(param.name);
}

/** A function LITERAL in expression position (`(x) => x * 2`, or a block-body
 *  lambda): a JS function expression. Captures are lexical — JS closures give
 *  the same shape the C backend builds environment structs for. */
export function build_function_expression(node: FunctionNode, status: BuildStatus): string {
	// The enclosing `ref` parameters stay writable, unless a parameter here
	// takes the name.
	const old_ref_params = status.ref_params;
	status.ref_params = new Set(old_ref_params);
	for (const param of node.params) status.ref_params.delete(js_name(param.name));
	const params = node.params.map((param) => boxed_param_signature(param, status)).join(", ");
	const body = capture_body(status, () => {
		for (const param of node.params) emit_ref_prologue(param, status);
		emit_function_statements(node.statements, status, node);
	});
	status.ref_params = old_ref_params;
	const fn = `function (${params}) {\n${body}${"\t".repeat(status.indent)}}`;

	// Nomen takes a capture once, when the closure is created: a later write
	// to the source is not seen (a value struct is copied; a scalar is just
	// its value). JS closures capture bindings, so shadow each such capture
	// with an IIFE parameter — `__copy` for a value struct.
	const snapshots = (node.captures ?? []).flatMap((capture) => {
		if (capture.is_move || capture.type?.is_ref) return [];
		const name = js_name(capture.name);
		if (is_value_struct(capture.type?.name, status)) return [{ name, value: `__copy(${name})` }];
		if (is_scalar_capture(capture.type)) return [{ name, value: name }];
		return [];
	});
	if (snapshots.length === 0) return fn;
	const names = snapshots.map((s) => s.name).join(", ");
	return `((${names}) => ${fn})(${snapshots.map((s) => s.value).join(", ")})`;
}

/** A built-in scalar (or `string`, an immutable JS value) captured by value. */
function is_scalar_capture(type: Type | undefined): boolean {
	if (!type || type.is_array || type.is_view) return false;
	return !!get_built_in_type(type.name);
}

/** A `ref` parameter other than the `self` receiver. The parser records `ref`
 *  on the type for ordinary parameters (`ref int x`) and on the parameter
 *  itself for `ref self`. */
function is_ref_param(param: {
	is_self_param?: boolean;
	is_ref?: boolean;
	type?: { is_ref?: boolean };
}): boolean {
	if (param.is_self_param) return false;
	return !!(param.is_ref || param.type?.is_ref);
}
