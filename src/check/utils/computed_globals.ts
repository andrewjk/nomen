import { is_branch_expression } from "../../build_common/branching_join.ts";
import { type_arg_wrapper_name } from "../../build_common/mono_name.ts";
import type ArrayValuesNode from "../../nodes/ArrayValuesNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import clone_node from "../../nodes/clone_node.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import { expression_to_source } from "../../nodes/expression_to_source.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import check_node from "../check_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import { get_or_create_wrapper_struct, wrap_slot_value } from "./generic_arg_wrap.ts";
import { clone_type } from "./tuple_struct.ts";

/**
 * How `main` fills a file-scope variable that needs more than a plain store. The
 * native builds swap it in (build_common/split_computed_globals.ts).
 */
export interface GlobalStore {
	/** (None for `var int[2] zs`: its storage starts as zeros.) */
	value?: BaseNode;
	allocations: BaseNode[];
	/** The struct whose `value` field is the variable's storage. */
	wrapper?: Type;
	/** That field's type. */
	type?: Type;
	/** A fixed array: one only `main` reads can stay a local there. */
	is_fixed?: boolean;
}

/** The declarations `store_choice` makes. */
const LOCALS = new WeakSet<DeclarationNode>();
const STORES = new WeakMap<DeclarationNode, GlobalStore>();

export function global_store_of(decl: DeclarationNode): GlobalStore | undefined {
	return STORES.get(decl);
}

/**
 * An enum or a dynamic array has no file-scope storage of its own, so a global of
 * one lives in the field of a wrapper struct, which has. A string chosen by an
 * `if`, `match` or `switch` is made in a local of `main` first.
 *
 * Call before the declaration is checked, with the value as written; the result
 * is to be called after, when its type is known.
 */
export function prepare_global_store(
	decl: DeclarationNode,
	status: CheckStatus,
): (() => void) | undefined {
	if (status.arch === "js" || status.stack.some((n) => n.node_type !== "root")) return undefined;
	if (decl.is_library || LOCALS.has(decl)) return undefined;
	// (Checked again: its value no longer is as written.)
	if (STORES.has(decl)) return undefined;
	if (decl.declaration !== "var" && decl.declaration !== "const") return undefined;
	if (!decl.value) return () => store_zeroed_array(decl, status);
	if (decl.value.node_type === "value" || decl.value.node_type === "func") return undefined;
	const written = clone_node(decl.value);
	return () => {
		const type = decl.type;
		if (!type.name || type.is_view || type.is_ref || !decl.value) return;
		if (type.name === "string" && !type.is_array) {
			if (is_branch_expression(written)) store_choice(decl, written, status);
			return;
		}
		const is_enum = !type.is_array && status.enums.some((e) => e.name === type.name);
		const is_constant = decl.declaration === "const" && !has_call(written);
		const is_literal = decl.value.node_type === "array";
		const is_dynamic =
			!!type.is_array && !type.length && !(is_literal && decl.declaration === "const");
		// (A `const` of literals is data, which every function can read.)
		const is_fixed = !!type.is_array && !!type.length && is_literal && !is_constant;
		if (!is_dynamic && !is_fixed && !(is_enum && !is_constant)) return;
		// (No System library, so nothing to build.)
		if (type.is_array && !status.traits.some((t) => t.name === "Copyable")) return;
		// Every function reads it as the heap array it is.
		if (is_dynamic) type.storage_kind = "heap_array";
		const inner = clone_type(type);
		inner.is_const_ref = false;
		// (A written length, as a field's is: the C build reads such a field in place.)
		if (is_fixed) inner.length = Object.assign(clone_node(type.length!), { start: decl.start });
		// (The usual name doesn't say how long the array is.)
		const size =
			is_fixed &&
			`${type_arg_wrapper_name(inner)}_${(decl.value as ArrayValuesNode).values.length}`;
		const wrapper = get_or_create_wrapper_struct(inner, status, size || undefined).name;
		const value = wrap_slot_value(written, wrapper);
		const allocations = check_apart(value, status);
		if (allocations)
			STORES.set(decl, {
				value,
				allocations,
				wrapper: new Type(wrapper),
				type: inner,
				is_fixed,
			});
	};
}

/** `var int[2] zs`, whose elements start as zeros. */
function store_zeroed_array(decl: DeclarationNode, status: CheckStatus): void {
	const { type } = decl;
	if (!type?.is_array || !type.length || type.elem || type.is_view || type.is_ref) return;
	if (!status.traits.some((t) => t.name === "Copyable")) return;
	const inner = clone_type(type);
	inner.is_const_ref = false;
	const length = expression_to_source(type.length).replace(/\W/g, "_");
	inner.length = Object.assign(clone_node(type.length), { start: decl.start });
	const name = `${type_arg_wrapper_name(inner)}_${length}`;
	const wrapper = get_or_create_wrapper_struct(inner, status, name).name;
	STORES.set(decl, {
		allocations: [],
		wrapper: new Type(wrapper),
		type: inner,
		is_fixed: true,
	});
}

function store_choice(decl: DeclarationNode, written: BaseNode, status: CheckStatus): void {
	const name = `_init_${status.var_name_counter.value++}`;
	const local = new DeclarationNode(
		decl.start,
		"private",
		"const",
		name,
		clone_type(decl.type),
		written,
	);
	LOCALS.add(local);
	const values = status.values.length;
	const allocations = check_apart(local, status);
	status.values.length = values;
	if (!allocations) return;
	const value = new ValueNode(decl.start, name, clone_type(decl.type));
	STORES.set(decl, { value, allocations: [...allocations, local] });
}

function has_call(node: BaseNode): boolean {
	return ["func_call", "access_func"].includes(node.node_type) || child_nodes(node).some(has_call);
}

/** Check `node`, whose value has been checked in the declaration itself, and
 *  return the temporaries it needs (undefined if it has errors). */
function check_apart(node: BaseNode, status: CheckStatus): BaseNode[] | undefined {
	const { errors, warnings, allocations } = status;
	status.errors = [];
	status.warnings = [];
	status.allocations = [];
	check_node(node, status);
	const made = status.allocations;
	const ok = !status.errors.length;
	Object.assign(status, { errors, warnings, allocations });
	return ok ? made : undefined;
}
