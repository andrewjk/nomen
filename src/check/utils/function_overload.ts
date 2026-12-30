import { is_branch_expression } from "../../build_common/branching_join.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import type AccessNode from "../../nodes/AccessNode.ts";
import type ArrayValuesNode from "../../nodes/ArrayValuesNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import FunctionNode from "../../nodes/FunctionNode.ts";
import type GroupedNode from "../../nodes/GroupedNode.ts";
import type IfElseNode from "../../nodes/IfElseNode.ts";
import type LetNode from "../../nodes/LetNode.ts";
import type OperationNode from "../../nodes/OperationNode.ts";
import StructNode from "../../nodes/StructNode.ts";
import type SwitchNode from "../../nodes/SwitchNode.ts";
import Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import { has_named_args, named_arg_slots } from "./named_args.ts";
import type_from_value_node from "./type_from_value_node.ts";

/**
 * The argument types overload resolution compares. An array literal isn't
 * typed until it's checked against the chosen parameter, so its type here
 * comes from its first element (`["a"]` is a `string` array); an empty `[]`
 * is an array of unknown element type, which fits any array parameter.
 */
export function overload_arg_types(args: BaseNode[], status: CheckStatus): Type[] {
	return args.map((arg) => {
		const type = type_from_value_node(arg, status);
		if (arg.node_type === "access" && !type?.name) return peek_access_type(arg, status) ?? type;
		if ((arg.node_type === "op" || arg.node_type === "grouped") && !type?.name) {
			return peek_operation_type(arg, status) ?? type;
		}
		if (is_branch_expression(arg) && !type?.name) {
			return peek_branch_type(arg, status) ?? type;
		}
		if (arg.node_type !== "array" || type?.name) return type;
		const first = (arg as ArrayValuesNode).values[0];
		const elem = first ? type_from_value_node(first, status) : undefined;
		const literal = new Type(elem?.name ?? "", false, true);
		return literal;
	});
}

/**
 * The type of a not-yet-checked `if`, `switch` or `match` argument, read from
 * the first arm whose value has one. Without it `sb.append(if am -> "AM" else
 * -> "PM")` fell to the last overload (`char`).
 */
function peek_branch_type(node: BaseNode, status: CheckStatus): Type | undefined {
	const { if_branch, cases, else_branch } = node as Partial<IfElseNode & SwitchNode>;
	const branches = [if_branch, ...(cases ?? []).map((c) => c.branch), else_branch];
	for (const branch of branches) {
		const last = branch?.statements.at(-1);
		if (last?.node_type !== "let") continue;
		const value = (last as LetNode).value;
		const type = value && overload_arg_types([value], status)[0];
		if (type?.name) return type;
	}
	return undefined;
}

/**
 * The type of a not-yet-checked `a.field` / `a.method(...)` argument (an
 * access node is only typed once checked, after the overload is chosen),
 * read structurally from the receiver's struct: the field's declared type, or
 * the method's return type when every overload of that name agrees. Without
 * it `sb.append(v.text)` fell to the last overload (`char`). Undefined when
 * the receiver isn't a plain registered struct.
 */
function peek_access_type(node: BaseNode, status: CheckStatus): Type | undefined {
	const access = node as AccessNode;
	const target_type =
		access.target.node_type === "access"
			? peek_access_type(access.target, status)
			: type_from_value_node(access.target, status);
	if (!target_type?.name || target_type.type_args?.length || target_type.is_array) return;
	const struct = structs_named(status.structs, target_type.name).find((s) => !s.is_generic);
	if (!struct) return;
	if (access.access.node_type === "access_field") {
		const field = struct.fields.find((f) => f.name === access.access.name);
		if (field?.type?.name) return field.type;
		// The built-in `length` (strings carry no declared field for it).
		return access.access.name === "length" ? new Type("int") : undefined;
	}
	const methods = struct.functions.filter((f) => f.name === access.access.name);
	const returns = methods.map((f) => f.return_type);
	if (!returns.length || !returns[0]?.name) return;
	if (returns.some((r) => r?.name !== returns[0].name || !!r.type_args?.length)) return;
	return returns[0];
}

const ARITHMETIC_OPS = new Set(["+", "-", "*", "/", "%", "<<", ">>", "&", "|", "^"]);
const BOOL_OPS = new Set(["==", "!=", ">", ">=", "<", "<=", "&&", "||", "!"]);

/**
 * The type of a not-yet-checked operation argument (an operation node is
 * only typed once checked, after the overload is chosen), read from its
 * operands: arithmetic takes its operands' type, a comparison is a `bool`.
 * Without it `sb.append(i - k)` fell to the last overload (`char`).
 */
function peek_operation_type(node: BaseNode, status: CheckStatus): Type | undefined {
	const peek = (n: BaseNode): Type | undefined => {
		const t = type_from_value_node(n, status);
		if (t?.name) return t;
		if (n.node_type === "access") return peek_access_type(n, status);
		if (n.node_type === "op" || n.node_type === "grouped") return peek_operation_type(n, status);
		return undefined;
	};
	if (node.node_type === "grouped") return peek((node as GroupedNode).value);
	const op = node as OperationNode;
	if (BOOL_OPS.has(op.op)) return new Type("bool");
	if (op.op === "u-") return peek(op.left_value);
	if (!ARITHMETIC_OPS.has(op.op)) return undefined;
	const left = peek(op.left_value);
	const right = peek(op.right_value);
	if (left?.name && right?.name && left.name !== right.name) return undefined;
	const t = left?.name ? left : right;
	return t?.name && !t.is_array && !t.is_nullable ? t : undefined;
}

export function find_function_by_params(
	functions: FunctionNode[],
	name: string,
	arg_types: Type[],
	arg_names?: (string | undefined)[],
): FunctionNode | undefined {
	// The private field-wise `#init` a synthesized `copy()` builds with is
	// bound by that call directly (check_function_call_node), never by
	// overload resolution.
	const candidates = functions.filter((f) => f.name === name && !f.is_copy_shell_init);
	if (candidates.length === 0) return undefined;
	if (candidates.length === 1) return candidates[0];

	// Named arguments: a candidate fits when every name is one of its
	// parameters and its other parameters are filled by position or have
	// defaults; argument types are compared against the slot each fills.
	if (has_named_args(arg_names)) {
		const fitting: FunctionNode[] = [];
		for (const func of candidates) {
			const params = func.params.filter((p) => !p.is_self_param);
			const slots = named_arg_slots(params, arg_names!, arg_types.length, name);
			if (typeof slots === "string") continue;
			fitting.push(func);
			if (slots.every((slot, i) => types_match(params[slot].type, arg_types[i]))) return func;
		}
		return fitting[0] ?? candidates[candidates.length - 1];
	}

	for (const func of candidates) {
		const params = func.params.filter((p) => !p.is_self_param);
		if (params.length !== arg_types.length) continue;
		let match = true;
		for (let i = 0; i < params.length; i++) {
			if (!types_match(params[i].type, arg_types[i])) {
				match = false;
				break;
			}
		}
		if (match) return func;
	}

	// No exact match: an overload whose extra trailing parameters all have
	// defaults fits a shorter call (`Label("q")` against
	// `#init(string prefix, int n = 1)`); the call check fills the defaults.
	for (const func of candidates) {
		const params = func.params.filter((p) => !p.is_self_param);
		if (params.length <= arg_types.length || params.some((p) => p.is_variadic)) continue;
		if (typeof named_arg_slots(params, [], arg_types.length, name) === "string") continue;
		if (arg_types.every((t, i) => types_match(params[i].type, t))) return func;
	}

	// Still nothing: prefer an overload whose arity fits, so the full
	// argument check reports a type error against the right signature
	// instead of "Too many parameters" against another one.
	const same_arity = candidates.filter(
		(f) => f.params.filter((p) => !p.is_self_param).length === arg_types.length,
	);
	if (same_arity.length) return same_arity[same_arity.length - 1];
	return candidates[candidates.length - 1];
}

function types_match(param_type: Type, arg_type: Type): boolean {
	if (!arg_type) return false;
	// An empty array literal (or one whose elements aren't typed yet).
	if (arg_type.is_array && !arg_type.name) return !!param_type.is_array;
	if (!param_type.name && !arg_type.name) return true;
	if (param_type.name === arg_type.name) {
		if (param_type.is_array && arg_type.is_array) {
			// A heap `Array<T>` (or unsized) parameter takes any length; a
			// fixed `T[n]` one compares literal lengths when both are known.
			if (param_type.is_array_heap || !param_type.length || !arg_type.length) return true;
			const pl = (param_type.length as { value?: unknown }).value;
			const al = (arg_type.length as { value?: unknown }).value;
			return pl === undefined || al === undefined || String(pl) === String(al);
		}
		return param_type.is_array === arg_type.is_array;
	}
	return false;
}

export function is_overloaded(struct: StructNode, func_name: string): boolean {
	// The copy shell has its own label (mangled_label) and is never resolved
	// by overloading, so it doesn't make a written `#init` overloaded: that
	// `#init` keeps its plain `<Struct>_init` label wherever it's called from.
	return struct.functions.filter((f) => f.name === func_name && !f.is_copy_shell_init).length > 1;
}

function sanitize_label(name: string): string {
	return name.replace(/#/g, "");
}

export function mangled_label(func: FunctionNode, struct_name: string): string {
	// The private field-wise `#init` a synthesized `copy()` builds with
	// (copy_synthesis) has its own label: its parameter types may match a
	// written `#init`'s exactly. (`<Struct>__…` — a method label is
	// `<Struct>_<name>`, and an `#init` overload's `<Struct>_init__<types>`.)
	if (func.is_copy_shell_init) return `${struct_name}__copy_init`;
	const non_self = func.params.filter((p) => !p.is_self_param);
	const func_name = sanitize_label(func.name);
	if (func.keeps_plain_label) return `${struct_name}_${func_name}`;
	if (non_self.length === 0) {
		return `${struct_name}_${func_name}${func.is_extension ? "__" : ""}`;
	}
	const suffix = non_self.map((p) => p.type.name || "any").join("_");
	// A DOUBLE underscore separates the method name from its parameter types:
	// a single `_` makes an overloaded `append(string)` spell exactly like a
	// distinct method named `append_string` (`Struct_append_string`), a real
	// collision (StringBuilder.append vs StringBuilder.append_string).
	return `${struct_name}_${func_name}__${suffix}`;
}
