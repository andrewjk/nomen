import { get_built_in_type } from "../../built_in_types.ts";
import AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import CastNode from "../../nodes/CastNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import clone_node from "../../nodes/clone_node.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import type FormatSpec from "../../types/FormatSpec.ts";
import check_node from "../check_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import check_format_spec_arg from "./format_spec_arg.ts";
import { INTERP_PREFIX } from "./interp_arg_kinds.ts";
import type_from_value_node from "./type_from_value_node.ts";

/** What a split append may call, for the pass that runs before types are known. */
export const APPEND_NAMES = [
	"append_char",
	"append_fixed",
	"append_float",
	"append_int",
	"append_padded",
	"append_padded_int",
	"append_string_view",
];

/**
 * An interpolated string appended to a `StringBuilder` goes in piece by piece:
 *
 *     sb.append("\{id}: \{name:>8}\n")
 *
 * is checked as
 *
 *     sb.append_int(id)
 *     sb.append_string_view(": ")
 *     Format.append_padded(ref sb, name, 8)
 *     sb.append_char('\n')
 *
 * Building the text first makes a string for each argument with a format
 * spec and one for the whole, all freed once their bytes are copied.
 *
 * Only for arguments that read variables and fields, and do arithmetic on
 * them: a call could read the builder, or leave the function early (`try`),
 * after the pieces before it went in. An argument that names the builder
 * is left alone for the same reason. A view can't point into the builder:
 * `to_string` and `take_since` give their bytes away.
 *
 * JavaScript appends to a string, so has nothing to gain.
 *
 * Returns the statements to put in place of `statement`, unchecked, or
 * undefined to keep it.
 */
export function split_append(statement: BaseNode, status: CheckStatus): BaseNode[] | undefined {
	if (status.arch === "js" || statement.node_type !== "access") return undefined;
	const { target } = statement as AccessNode;
	const access = method_call(statement, "append");
	if (!access) return undefined;
	const call = access.params[0] as FunctionCallNode | undefined;
	if (access.params.length !== 1 || call?.node_type !== "func_call") return undefined;
	if (!call.name.startsWith(INTERP_PREFIX) || access.param_names?.length) return undefined;
	const builder = root_name(target);
	if (!builder || !is_plain(checked_type(target, status), "StringBuilder")) return undefined;

	const literals = literal_pieces((call.params[0] as ValueNode).value, call.params.length - 1);
	if (!literals) return undefined;
	const { start } = statement;
	const steps: BaseNode[] = [];
	const append = (name: string, value: BaseNode): void => {
		const append_call = new AccessFunctionCallNode(start, name, undefined, [value]);
		steps.push(new AccessNode(start, clone_node(target), append_call));
	};
	for (let i = 0; i < literals.length; i++) {
		if (i > 0) {
			const arg = call.params[i];
			const step = argument_piece(arg, call.format_specs?.[i - 1], builder, status);
			if (!step) return undefined;
			if (step.format) {
				const format_call = new AccessFunctionCallNode(start, step.name, undefined, [
					clone_node(target),
					...step.values,
				]);
				format_call.ref_param_indices = [0];
				steps.push(new AccessNode(start, new ValueNode(start, "Format"), format_call));
			} else {
				append(step.name, step.values[0]);
			}
		}
		const text = literals[i];
		if (text === "") continue;
		const char = char_literal(text);
		if (char) append("append_char", new ValueNode(start, char, new Type("char", true)));
		else append("append_string_view", new ValueNode(start, `"${text}"`, new Type("string", true)));
	}
	return steps.length ? steps : undefined;
}

interface Piece {
	/** A `Format` function taking the builder first, not a method of the builder. */
	format?: boolean;
	name: string;
	values: BaseNode[];
}

/** How to append one argument, or undefined when it has to be rendered before the rest. */
function argument_piece(
	arg: BaseNode,
	spec: FormatSpec | null | undefined,
	builder: string,
	status: CheckStatus,
): Piece | undefined {
	const { target } = arg as AccessNode;
	const wrap = method_call(arg, "to_string");
	if (!wrap || wrap.params.length || !only_reads(target, builder)) return undefined;
	const type = checked_type(target, status);
	const info = type && is_plain(type, type.name) ? get_built_in_type(type.name) : undefined;
	const is_text = type?.name === "string" && !type.is_array && !type.is_nullable && !type.is_ref;
	if (!is_text && (!info || info.kind === "func")) return undefined;
	const int_value =
		info?.kind === "int" && (info.signed || (info.bits ?? 64) < 64)
			? type!.name === "int"
				? target
				: new CastNode(target.start, target, new Type("int"))
			: undefined;

	if (!spec) {
		if (is_text) return { name: "append_string_view", values: [target] };
		if (int_value) return { name: "append_int", values: [int_value] };
		if (type!.name === "float") return { name: "append_float", values: [target] };
		if (type!.name === "char") return { name: "append_char", values: [target] };
		return { name: "append_string_view", values: [arg] };
	}
	const errors = status.errors.length;
	const lowered = check_format_spec_arg(arg, spec, status) as AccessNode | undefined;
	const format_call = lowered?.access as AccessFunctionCallNode | undefined;
	// (A bad spec is reported when the whole argument is checked.)
	status.errors.length = errors;
	if (!lowered || !format_call) return undefined;
	const { name, params } = format_call;
	if (name === "float_fixed") return { format: true, name: "append_fixed", values: params };
	if (name === "pad" && params[0] === arg) {
		if (is_text) return { format: true, name: "append_padded", values: [target, params[1]] };
		if (int_value) {
			return { format: true, name: "append_padded_int", values: [int_value, params[1]] };
		}
		return { format: true, name: "append_padded", values: params };
	}
	return { name: "append_string_view", values: [lowered] };
}

/** The call a node makes, if it calls a method of that name. */
function method_call(node: BaseNode, name: string): AccessFunctionCallNode | undefined {
	if (node.node_type !== "access") return undefined;
	const { access } = node as AccessNode;
	if (access.node_type !== "access_func" || access.name !== name) return undefined;
	return access as AccessFunctionCallNode;
}

/** The type of an expression checked on a copy, or undefined if it has an error. */
function checked_type(node: BaseNode, status: CheckStatus): Type | undefined {
	const copy = clone_node(node);
	const errors = status.errors.length;
	const warnings = status.warnings?.length ?? 0;
	const ok = check_node(copy, status) && status.errors.length === errors;
	status.errors.length = errors;
	if (status.warnings) status.warnings.length = warnings;
	return ok ? type_from_value_node(copy, status) : undefined;
}

function is_plain(type: Type | undefined, name: string): boolean {
	if (type?.name !== name) return false;
	return !type.is_array && !type.is_view && !type.is_nullable && !type.is_pointer;
}

/** The variable a name or a chain of fields starts from. */
function root_name(node: BaseNode): string | undefined {
	if (node.node_type === "value") return (node as ValueNode).value;
	if (node.node_type !== "access") return undefined;
	const { target, access } = node as AccessNode;
	return access.node_type === "access_field" ? root_name(target) : undefined;
}

const ARITHMETIC = new Set(["+", "-", "*", "/", "%", "&", "|", "^", "<<", ">>"]);

/** Whether an expression only reads variables, other than the builder's, and combines numbers. */
function only_reads(node: BaseNode, builder: string): boolean {
	switch (node.node_type) {
		case "value":
			return (node as ValueNode).value !== builder;
		case "access":
			if ((node as AccessNode).access.node_type !== "access_field") return false;
			return only_reads((node as AccessNode).target, builder);
		case "op":
			if (!ARITHMETIC.has((node as unknown as { op: string }).op)) return false;
			break;
		case "cast":
		case "grouped":
			break;
		default:
			return false;
	}
	return child_nodes(node).every((child) => only_reads(child, builder));
}

/**
 * The text around the arguments, one more piece than there are arguments, as
 * it was written (escapes and all). Undefined when the text itself holds a
 * `%s`, which the parser's pattern can't tell from an argument.
 */
function literal_pieces(pattern: string, args: number): string[] | undefined {
	if (!/^"[^]*"$/.test(pattern) || pattern.startsWith('"""')) return undefined;
	const pieces = pattern.slice(1, -1).split("%s");
	return pieces.length === args + 1 ? pieces : undefined;
}

/** A single character's literal, for the characters both kinds of literal spell alike. */
function char_literal(text: string): string | undefined {
	return /^(?:[ -!#-&(-[\]-~]|\\[nt])$/.test(text) ? `'${text}'` : undefined;
}
