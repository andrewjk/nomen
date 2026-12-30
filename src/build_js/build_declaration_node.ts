import { structs_named } from "../build_common/structs_named.ts";
import { get_built_in_type } from "../built_in_types.ts";
import type AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../nodes/AccessNode.ts";
import type DeclarationNode from "../nodes/DeclarationNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import Type from "../nodes/Type.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import { emit, expr, next_temp } from "./build_node.ts";
import { struct_zero_object } from "./build_struct_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { is_slot_borrow } from "./library.ts";
import { function_label, js_name } from "./names.ts";
import { copy_for_owner, wrap_for_type } from "./types.ts";

/** Emit a `var`/`const` declaration. Uninitialized locals get the type's
 *  zero value (JS `let x;` would be `undefined`, which no Nomen value is). */
export default function build_declaration_node(node: DeclarationNode, status: BuildStatus): void {
	// A redeclared name no longer aliases an earlier slot.
	status.slot_aliases?.delete(node.name);
	if (emit_value_slot_alias(node, status)) return;
	// `const int x` is assigned later, once on each path.
	const keyword = node.declaration === "const" && node.value ? "const" : "let";
	const name = js_name(node.name);
	const raw = node.value ? expr(node.value, status) : zero_value(node.type, status);
	// An owning binding of a `mv` struct array element (checker-stamped
	// `copy_on_bind`) is a deep copy here too: a JS read aliases the object.
	// A `ref` binding (`ref v = map.get_or_panic(k)`) is the element itself.
	const copied =
		!node.value || node.is_ref_binding
			? raw
			: node.copy_on_bind
				? `__copy(${raw})`
				: copy_for_owner(raw, node.value, node.type?.name, status);
	// A func-typed binding's type is its call's return type: no int wrap.
	const value =
		node.value && node.func_params === undefined ? wrap_for_type(copied, node.type) : copied;
	emit(status, `${keyword} ${name} = ${value};`);
	// `const q = mv r swap x`: the source holds its replacement from here on.
	if (node.swap && node.value) emit(status, `${raw} = ${expr(node.swap, status)};`);
	// A declaration-lambda local to a function carries the checker's scoped
	// label (`<parent>_<name>`), which direct calls and value references
	// resolve to: bind it to the same function.
	if (node.value?.node_type === "func") {
		const label = function_label(node.value as FunctionNode);
		if (label !== name) emit(status, `const ${label} = ${name};`);
	}
}

function zero_value(type: Type | undefined, status: BuildStatus): string {
	if (!type) return "null";
	if (type.is_array) {
		// A fixed-size scalar array (`var int[3] a`) starts as N zero
		// elements, as on the native backends; a value-struct element (a
		// nullable-element wrapper slot, `var int?[4] a`) as N zeroed structs.
		const n =
			type.length?.node_type === "value" ? String((type.length as ValueNode).value) : undefined;
		if (n && /^\d+$/.test(n) && !type.elem && get_built_in_type(type.name)) {
			return `Array.from({ length: ${n} }, () => ${zero_value(new Type(type.name), status)})`;
		}
		const struct = structs_named(status.structs, type.name).find(
			(s) => !s.is_simple_type && !s.is_class && !s.is_generic,
		);
		if (n && /^\d+$/.test(n) && !type.elem && struct) {
			return `Array.from({ length: ${n} }, () => (${struct_zero_object(struct, status)}))`;
		}
		return "[]";
	}
	const info = get_built_in_type(type.name);
	switch (info?.kind) {
		case "int":
			return "0n";
		case "float":
			return "0";
		case "bool":
			return "false";
		case "char":
		case "string":
			return '""';
		default:
			return "null";
	}
}

/**
 * `ref s = ss.at(i)` (the checker's `slot_ptr` element borrow, or a Map
 * value's `get_ptr`): pin the container and the index/key in temps and make
 * the name an alias for the slot, so a store through `s` lands in the
 * container as it does natively — a scalar or string, or a whole struct
 * (`v = List<int>()` replaces the element; a plain binding to the element
 * object would only re-bind the local).
 */
function emit_value_slot_alias(node: DeclarationNode, status: BuildStatus): boolean {
	const value = node.value;
	if (!value || value.node_type !== "access") return false;
	const access = value as AccessNode;
	if (access.access.node_type !== "access_func") return false;
	const call = access.access as AccessFunctionCallNode;
	if (call.is_with_slot) {
		// The `with` binding over a Locked<T>: every read and write of the
		// name goes to the Locked's `.value`, so an assignment replaces the
		// guarded value as the native slot store does.
		const container = next_temp(status, "slot");
		emit(status, `const ${container} = ${expr(access.target, status)};`);
		if (!status.slot_aliases) status.slot_aliases = new Map();
		status.slot_aliases.set(node.name, { read: `${container}.value` });
		return true;
	}
	// A container lowered from its Nomen body says where its slot is.
	if (is_slot_borrow(call.name)) {
		status.slot_address_of = call;
		const address = expr(value, status);
		const found = status.slot_address_of === undefined;
		status.slot_address_of = undefined;
		if (found) {
			const temp = next_temp(status, "borrow");
			emit(status, `const ${temp} = ${address};`);
			if (!status.slot_aliases) status.slot_aliases = new Map();
			status.slot_aliases.set(node.name, { read: `${temp}.slots[${temp}.i]` });
			return true;
		}
	}
	const is_list = call.name === "slot_ptr";
	const is_insert = call.name === "insert_ptr";
	if (is_insert ? call.params.length !== 2 : call.params.length !== 1) return false;
	if (!is_list && !is_insert && call.name !== "get_ptr") return false;
	if (!node.type || node.type.is_array || node.type.is_view) {
		return false;
	}
	const container = next_temp(status, "slot");
	const index = next_temp(status, "sloti");
	emit(status, `const ${container} = ${expr(access.target, status)};`);
	const key = expr(call.params[0], status);
	emit(status, `const ${index} = ${is_list ? `Number(${key})` : key};`);
	// `ref n = m.get_or_insert(k, f)`: insert first, then alias the slot.
	if (is_insert) {
		emit(status, `__map_get_or_insert(${container}, ${index}, ${expr(call.params[1], status)});`);
	}
	if (!status.slot_aliases) status.slot_aliases = new Map();
	status.slot_aliases.set(
		node.name,
		is_list
			? { read: `${container}[${index}]` }
			: {
					read: `${container}.get(${index})`,
					write: (v) => `${container}.set(${index}, ${v})`,
				},
	);
	return true;
}
