import type BuildStatus from "../build_c/BuildStatus.ts";
import { is_whole_assigned } from "../check/utils/reassigned_array.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type OperationNode from "../nodes/OperationNode.ts";
import type Type from "../nodes/Type.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import { is_producer_call, takes_temp } from "./string_return_analysis.ts";
import { structs_named } from "./structs_named.ts";
import tuple_return_owned_element from "./tuple_return_owned_element.ts";

/**
 * The string paths of a tuple struct: its string fields, and those of the
 * tuples nested in it (`[[int, string], string]` → `_0._1`, `_1`). A tuple
 * owns its strings path by path (C's `heap_string_fields` keys
 * `<local>.<path>`, aarch64's `heap_string_tuple_fields` offsets).
 */
export function tuple_string_paths(
	struct_name: string,
	status: Pick<BuildStatus, "structs">,
): string[] {
	const st = structs_named(status.structs, struct_name).find((s) => !s.is_simple_type);
	if (!st) return [];
	const paths: string[] = [];
	for (const f of st.fields) {
		const t = f.type;
		if (t.is_ref || t.is_view || t.is_array || t.is_nullable) continue;
		if (t.name === "string") {
			paths.push(f.name);
		} else if (t.name?.startsWith("_Tuple_") && t.name !== struct_name) {
			for (const inner of tuple_string_paths(t.name, status)) paths.push(`${f.name}.${inner}`);
		}
	}
	return paths;
}

/**
 * `r !! fallback` yielding a tuple that holds strings: the binding owns every
 * string path, on both arms. Returns those paths, or undefined when the type
 * isn't a tuple with strings.
 */
export function tuple_join_string_fields(
	type: Type | undefined,
	status: BuildStatus,
): string[] | undefined {
	if (!type?.name?.startsWith("_Tuple_") || type.is_array || type.is_nullable) return undefined;
	const paths = tuple_string_paths(type.name, status);
	return paths.length ? paths : undefined;
}

type Ownership =
	| Set<string>
	| { heap_strings?: Set<string>; heap_returning_functions?: Set<string> }
	| undefined;

interface OwnsContext {
	/** heap_strings, or the build status (for its heap-returning callees). */
	heap_strings: Ownership;
	/** A moved local's owned paths, for a store that takes it over. */
	recorded?: (name: string) => Set<string>;
	/** A moved string always hands over an owned buffer (C). */
	moved_owns: boolean;
	/**
	 * Every non-value expression element owns its string (a C local,
	 * where string returns are heap). The return boundary passes false: a
	 * borrow accessor's result (`.at(0)`) is copied there.
	 */
	expr_owned?: boolean;
}

/**
 * Whether `value` hands over an owned string at `path` (empty: `value` is
 * the string itself): a tuple literal by its element, nested literals by
 * theirs; a call's or `!!` join's result owns everything; a moved local
 * what it recorded; a variable's value nothing (its owner keeps it).
 */
function owns_path(value: BaseNode, path: string[], ctx: OwnsContext): boolean {
	let v = value;
	while (v.node_type === "grouped") v = (v as unknown as { value: BaseNode }).value;
	if (path.length === 0) {
		if (ctx.moved_owns && v.node_type === "value" && (v as ValueNode).is_moved) return true;
		return tuple_return_owned_element(v, ctx.heap_strings, ctx.expr_owned ?? true);
	}
	switch (v.node_type) {
		case "func_call": {
			const call = v as FunctionCallNode;
			if (!String(call.name ?? "").startsWith("_Tuple_")) return is_producer_call(v);
			const element = call.params[parseInt(path[0].replace(/^_/, ""), 10)];
			return !!element && owns_path(element, path.slice(1), ctx);
		}
		case "op":
			return (v as OperationNode).op === "!!" || is_producer_call(v);
		case "if":
		case "match":
		case "switch":
			return true;
		case "value": {
			const named = v as ValueNode;
			if (named.moves_payload || named.takes_temp) return true;
			if (!named.is_moved || !ctx.recorded) return false;
			return ctx.recorded(String(named.value)).has(path.join("."));
		}
		default:
			return is_producer_call(v);
	}
}

/**
 * The paths of a fresh tuple value (a call's result, a literal) that it
 * hands over owned: everything for a call, and for a literal the paths
 * whose element owns its string (see owns_path). `moved_owns` as for
 * tuple_join_arm_copies.
 */
export function tuple_owned_paths(
	value: BaseNode,
	paths: string[],
	heap_strings: Ownership,
	moved_owns = false,
	expr_owned = true,
): string[] {
	const ctx = { heap_strings, moved_owns, expr_owned };
	return paths.filter((p) => owns_path(value, p.split("."), ctx));
}

/**
 * The string paths `arm` of a `!!` must copy (see tuple_join_string_fields):
 * none for a call's result or a hidden temp it takes over, the paths of a tuple literal whose element
 * doesn't already own its string, and every path of a variable's value.
 * `moved_owns`: a moved string always hands over an owned buffer (the C
 * backend, where every string local owns its buffer and isn't listed in
 * `heap_strings`).
 */
export function tuple_join_arm_copies(
	arm: BaseNode,
	fields: string[],
	heap_strings: Set<string> | undefined,
	moved_owns = false,
): string[] {
	if (takes_temp(arm)) return [];
	if (arm.node_type === "value") return fields;
	const ctx = { heap_strings, moved_owns };
	return fields.filter((f) => !owns_path(arm, f.split("."), ctx));
}

/**
 * The string paths a store of `value` into a tuple that owns every string
 * path must copy: what the value doesn't hand over. A branch's arms and a
 * `!!` join copy for themselves; a match binding whose payload the match
 * hands out (`moves_payload`) hands over everything; a moved tuple local
 * the paths its owner had recorded as owned (`recorded`); any other
 * variable nothing (its owner keeps its own).
 */
export function tuple_store_copies(
	value: BaseNode,
	fields: string[],
	heap_strings: Set<string> | undefined,
	recorded: (name: string) => Set<string>,
	moved_owns = false,
): string[] {
	const ctx = { heap_strings, recorded, moved_owns };
	return fields.filter((f) => !owns_path(value, f.split("."), ctx));
}

/**
 * The string fields of a tuple local that owns all of them, or undefined
 * when it keeps the per-field records (only the fields its initializer
 * handed over are its own). A local owns every field when stores into it
 * could otherwise leave it owning some fields on one path and not another:
 * a `var` the function assigns as a whole later, and a local a branch
 * (`match`, `if`, `switch`) yields into. Each store then copies what its
 * value doesn't hand over (tuple_store_copies).
 */
export function tuple_local_owned_fields(
	decl: DeclarationNode,
	status: BuildStatus,
): string[] | undefined {
	if (decl.name.startsWith("_tuple_dst_") || !decl.value) return undefined;
	if (decl.declaration !== "var" && decl.declaration !== "const") return undefined;
	const fields = tuple_join_string_fields(decl.type, status);
	if (!fields) return undefined;
	let init = decl.value;
	while (init?.node_type === "grouped") init = (init as unknown as { value: BaseNode }).value;
	if (
		init &&
		(init.node_type === "if" || init.node_type === "match" || init.node_type === "switch")
	) {
		return fields;
	}
	const func = status.current_function;
	if (decl.declaration === "var" && func && is_whole_assigned(func, decl.name)) return fields;
	return undefined;
}

/**
 * The string paths a tuple-literal enum payload (`.ok([4, "x4"])`) must
 * copy: the case ctor takes a tuple as is and its payload freer frees every
 * path, so what the literal doesn't own (a literal, a borrow) is copied —
 * the return boundary's rule. Not a literal: none.
 */
export function tuple_literal_payload_copies(
	arg: BaseNode | undefined,
	status: BuildStatus,
): string[] {
	if (arg?.node_type !== "func_call") return [];
	const name = String((arg as FunctionCallNode).name ?? "");
	if (!name.startsWith("_Tuple_")) return [];
	const paths = tuple_string_paths(name, status);
	const owned = new Set(tuple_owned_paths(arg, paths, status, false, false));
	return paths.filter((p) => !owned.has(p));
}
