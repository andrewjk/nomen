import { mono_type_name } from "../build_common/mono_name.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { get_built_in_type } from "../built_in_types.ts";
import { is_box_type } from "../check/utils/box.ts";
import type AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import type AccessNode from "../nodes/AccessNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type RootNode from "../nodes/RootNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type Type from "../nodes/Type.ts";
import { expr, place_argument } from "./build_node.ts";
import { default_methods, zeroed_value } from "./build_struct_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import call_with_refs from "./call_with_refs.ts";
import { enum_case_value } from "./enums.ts";
import in_written_order from "./in_written_order.ts";
import {
	bigint_method,
	buffer_method,
	concurrency_method,
	is_buffer_type,
	is_class_buffer_type,
	is_slot_borrow,
	library_base_name,
	list_method,
	math_method,
	map_method,
	set_method,
	stable_list_method,
	string_builder_method,
} from "./library.ts";
import { is_native_library_type, library_method, library_method_call } from "./library_queue.ts";
import { method_label, user_call_label, user_method_label } from "./names.ts";
import { copy_if_value_struct, stamped_type } from "./types.ts";
import { kind_of, type_name_of } from "./types.ts";

/**
 * Emit a JS expression for a member access:
 *  - field access → `obj.field`;
 *  - static library calls (`Console.write`, `Format.pad`, …) → runtime helpers;
 *  - string/array builtins → the native JS equivalents;
 *  - the supported System containers (List/Map/StringBuilder) → their JS
 *    representations;
 *  - user struct methods → `<Struct>_<method>(self, args…)`.
 * Anything outside the supported subset becomes a loud runtime error.
 */
export default function build_access_node(node: AccessNode, status: BuildStatus): string {
	const access = node.access;
	if (access.node_type === "access_field") {
		const target_type = type_name_of(node.target);

		// A bitset case used as a value (`Permissions.read` → one bit).
		const bitset = status.bitsets.find((b) => b.name === target_type);
		if (bitset) {
			const index = bitset.cases.indexOf(access.name);
			if (index !== -1) return `(1n << ${index}n)`;
			return unsupported(`bitset ${target_type}.${access.name}`);
		}

		// A tag-only enum case used as a value (`Dir.north`).
		const enum_node = status.enums.find((e) => e.name === target_type);
		if (enum_node) {
			const case_index = enum_node.cases.findIndex((c) => c.name === access.name);
			if (case_index !== -1) return enum_case_value(enum_node, case_index, [], status);
		}

		// `length` on the container receivers is a declared property.
		if (access.name === "length" && library_base_name(target_type) === "StringBuilder") {
			return `BigInt(${expr(node.target, status)}.s.length)`;
		}
		if (access.name === "length" && library_base_name(target_type) === "Map") {
			return `BigInt(${expr(node.target, status)}.size)`;
		}
		if (access.name === "length" && library_base_name(target_type) === "Set") {
			return `BigInt(${expr(node.target, status)}.size)`;
		}
		if (access.name === "length" && library_base_name(target_type) === "List") {
			return `BigInt(${expr(node.target, status)}.length)`;
		}
		if (access.name === "length" && library_base_name(target_type) === "StableList") {
			return `BigInt(${expr(node.target, status)}.length)`;
		}
		// A Buffer's capacity is its array length; `data` is the raw slab
		// pointer, which only raw/unsafe bodies observe (and those are not
		// lowered to JS).
		if (is_buffer_type(target_type) && access.name === "cap") {
			return `BigInt(${expr(node.target, status)}.length)`;
		}
		if (is_buffer_type(target_type) && access.name === "data") {
			return "0n";
		}
		// A plain array/string `.length` is a JS number; Nomen's is an int.
		if (access.name === "length") {
			const target_kind = kind_of(node.target);
			if (target_kind === "array" || target_kind === "string") {
				return `BigInt(${expr(node.target, status)}.length)`;
			}
		}
		return `${expr(node.target, status)}.${access.name}`;
	}
	const call = access as AccessFunctionCallNode;
	const receiver = call.is_static ? undefined : node.target;
	return in_written_order(call, receiver, status, (target) =>
		build_method_call(target ?? node.target, call, status),
	);
}

function build_method_call(
	target: BaseNode,
	access: AccessFunctionCallNode,
	status: BuildStatus,
): string {
	const name = access.name;
	const args = access.params.map((p) => expr(p, status));
	const target_type = type_name_of(target);
	const native_type = library_base_name(target_type);
	const target_kind = kind_of(target);
	// A trait-typed receiver resolves to the concrete struct at check time;
	// the value itself is already that struct at runtime, so dispatch uses the
	// concrete class's method label. A generic receiver picks its
	// monomorphized struct when one is registered: the generic body's field
	// types are unstamped and its template constants unsubstituted.
	const target_stamp = stamped_type(target);
	const receiver_class =
		access.devirtualized_class ??
		(target_stamp?.type_args?.length ? mono_type_name(target_stamp) : target_type);

	// A call through a func-typed FIELD (`h.f(x)`): the field holds a JS
	// function, invoked with the struct as `self`? No — a func field has no
	// self; it is the stored function itself.
	if (access.is_func_field_call) {
		return call_with_refs(
			status,
			access.params,
			access.ref_param_indices,
			(arg_exprs) => `${expr(target, status)}.${name}(${arg_exprs.join(", ")})`,
		);
	}

	// A method the program adds to a library type, native or not.
	const added = (access as { resolved_function?: FunctionNode }).resolved_function;
	const added_to = added?.is_extension && (added.scope as StructNode | undefined);
	if (added && added_to && added_to.is_library) {
		return call_with_refs(status, access.params, access.ref_param_indices, (arg_exprs) =>
			library_method_call(
				added_to,
				added,
				access.is_static ? undefined : target,
				arg_exprs,
				status,
			),
		);
	}

	// A method the receiver's type takes from a trait as it is.
	const from = status.traits.find((t) => !!added && t.functions.includes(added));
	const through_trait = status.traits.some((t) => t.name === target_type);
	if (from && !through_trait && default_methods(from).includes(added!)) {
		return call_with_refs(
			status,
			access.params,
			access.ref_param_indices,
			(arg_exprs) =>
				`${method_label(from.name, name)}(${[expr(target, status), ...arg_exprs].join(", ")})`,
		);
	}

	// `Array<Array<T>>.with(row, n)`: n independent copies of the row.
	if (access.nested_with) {
		return `((v, n) => { const o = []; for (let i = 0; i < Number(n); i++) o.push(__copy(v)); return o; })(${args.join(", ")})`;
	}

	if (access.is_static) {
		if (target_type === "Console") return `Console_${name}(${args.join(", ")})`;
		if (target_type === "Format") return `Format_${name}(${args.join(", ")})`;
		if (target_type === "Math") {
			const mapped = math_method(name, args);
			if (mapped !== undefined) return mapped;
		}
		if (target_type === "Array" && name === "with") return `__array_with(${args.join(", ")})`;
		if (name === "parse" || name === "parse_or_null") {
			const parsed = number_parse_call(target_type, name, args[0]);
			if (parsed !== undefined) return parsed;
		}
		const time = target_type === "Time" ? time_call(name, args) : undefined;
		if (time !== undefined) return time;
		if (target_type === "TimeOs") return `__time_${name}(${args.join(", ")})`;
		if (name === "from_bits" && (target_type === "float" || target_type === "float64")) {
			return `__float_from_bits(${args[0]})`;
		}
		if (name === "from_bits" && target_type === "float32") return `__float32_from_bits(${args[0]})`;
		if (target_type === "Utf8") return utf8_call(name, args);
		// The OS layer under System.Process: each primitive is a runtime
		// function over Node's child_process (`__proc_*` in runtime.ts).
		if (target_type === "ProcessOs" || target_type === "TtyOs" || target_type === "SignalOs") {
			return call_with_refs(
				status,
				access.params,
				access.ref_param_indices,
				(arg_exprs) => `__proc_${name}(${arg_exprs.join(", ")})`,
			);
		}
		// System::Crypto's platform primitive, over node:crypto
		// (`__crypto_*` in runtime.ts).
		if (target_type === "CryptoOs") return `__crypto_${name}(${args.join(", ")})`;
		// `Task.all(a, b)` (specialized as `all_<A>_<B>`): every task has already run (tasks run when
		// started), so the result is the tuple of their results.
		if (library_base_name(target_type) === "Task" && /^all(_|$)/.test(name)) {
			const tuple = task_all_tuple(access.type);
			if (tuple) return `__task_all(${tuple}_init, [${args.join(", ")}])`;
		}
		const static_concurrency = concurrency_method(
			library_base_name(target_type),
			name,
			"undefined",
			args,
			true,
		);
		if (static_concurrency !== undefined) return static_concurrency;
		const enum_node = status.enums.find((e) => e.name === target_type);
		if (enum_node) {
			const case_index = enum_node.cases.findIndex((c) => c.name === name);
			if (case_index !== -1) return enum_case_value(enum_node, case_index, args, status);
		}
		const struct = structs_named(status.structs, target_type).at(0);
		if (struct) {
			return call_with_refs(
				status,
				access.params,
				access.ref_param_indices,
				(arg_exprs) =>
					`${user_call_label(struct, target_type, name, access.mangled_name)}(${arg_exprs.join(", ")})`,
			);
		}
		// A System-library struct's static method, lowered from its Nomen body.
		const library_struct = status.library_structs.find(
			(s) => s.name === receiver_class && !is_native_library_type(s.name),
		);
		const library_func =
			library_struct &&
			library_method(library_struct, name, args.length, true, access.mangled_name);
		if (library_struct && library_func) {
			return call_with_refs(status, access.params, access.ref_param_indices, (arg_exprs) =>
				library_method_call(library_struct, library_func, undefined, arg_exprs, status),
			);
		}
		return unsupported(`${target_type}.${name}`);
	}

	if (target_kind === "string" || target_kind === "char") {
		const text = expr(target, status);
		switch (name) {
			case "to_string":
				return text;
			case "length":
				return `BigInt(${text}.length)`;
			case "at":
				return `__string_at(${text}, ${args[0]})`;
			case "at_or_panic":
				return `__string_at(${text}, ${args[0]}${place_argument(access.start, status)})`;
			case "at_or":
				return `__string_at_or(${text}, ${args[0]}, ${args[1]})`;
			case "at_or_null":
				return `__at_or_null(${text}, ${args[0]})`;
			case "slice":
				return `${text}.slice(Number(${args[0]}), Number(${args[1]}))`;
			case "substring":
				return `__substring(${text}, ${args[0]}, ${args[1]})`;
			case "copy":
				return text;
			case "trim":
				return `${text}.trim()`;
			case "trim_start":
				return `${text}.replace(/^\\s+/, "")`;
			case "trim_end":
				return `${text}.replace(/\\s+$/, "")`;
			case "to_lowercase":
				return `${text}.toLowerCase()`;
			case "to_uppercase":
				return `${text}.toUpperCase()`;
			case "contains":
				return `${text}.includes(${args[0]})`;
			case "cmp":
				// `#op_cmp` (`a < b` is rewritten to `a.cmp(b) < 0`): JS string
				// order, as a Nomen int.
				return `((a, b) => (a < b ? -1n : a > b ? 1n : 0n))(${text}, ${args[0]})`;
			case "starts_with":
				return `${text}.startsWith(${args[0]})`;
			case "ends_with":
				return `${text}.endsWith(${args[0]})`;
			case "index_of":
				return `BigInt(${text}.indexOf(${args[0]}))`;
			case "index_of_from":
				return `BigInt(${text}.indexOf(${args[0]}, Number(${args[1]})))`;
			case "split":
			case "lines": {
				const struct = status.library_structs.find((s) => s.name === "string");
				const func = struct && library_method(struct, name, args.length, false);
				if (struct && func) return library_method_call(struct, func, target, args, status);
				break;
			}
			case "repeat":
				return `${text}.repeat(Math.max(0, Number(${args[0]})))`;
			case "last_index_of":
				return `BigInt(${text}.lastIndexOf(${args[0]}))`;
			case "last_index_of_from":
				return `BigInt(${text}.lastIndexOf(${args[0]}, Number(${args[1]})))`;
			case "replace_first":
				return `__replace_first(${text}, ${args[0]}, ${args[1]})`;
			case "replace_all":
				return `__replace_all(${text}, ${args[0]}, ${args[1]})`;
			case "char_code_at":
				return `BigInt(${text}.charCodeAt(Number(${args[0]})))`;
			case "char_code_at_or":
				return `__char_code_at_or(${text}, ${args[0]}, ${args[1]})`;
			case "char_code_at_or_panic":
				return `__char_code_at_or_panic(${text}, ${args[0]}${place_argument(access.start, status)})`;
			case "hash":
				return `__string_hash(${text})`;
			case "is_digit":
				return `/^[0-9]$/.test(${text})`;
			case "is_alpha":
				return `/^[A-Za-z]$/.test(${text})`;
			case "is_alphanumeric":
				return `/^[A-Za-z0-9]$/.test(${text})`;
			case "is_ascii_space":
				return `/^[\\t-\\r ]$/.test(${text})`;
		}
		return unsupported(`string.${name}`);
	}

	if (target_kind === "array") {
		const list = expr(target, status);
		switch (name) {
			case "length":
				return `BigInt(${list}.length)`;
			case "at":
				return `${list}[Number(${args[0]})]`;
			case "at_or_null":
				return `__at_or_null(${list}, ${args[0]})`;
			case "at_or":
				return `__array_at_or(${list}, ${args[0]}, ${args[1]})`;
			case "at_or_panic":
				return `__array_at_or_panic(${list}, ${args[0]}${place_argument(access.start, status)})`;
			case "first":
				return `${list}[0]`;
			case "at_end":
				return `${list}[${list}.length - 1]`;
			case "set":
				return `(${list}[Number(${args[0]})] = ${stored_args(access.params, status)[1]})`;
			case "push":
				return `${list}.push(${stored_args(access.params, status)[0]})`;
			case "pop":
				return `${list}.pop()`;
			case "slice":
				return `${list}.slice(Number(${args[0]}), Number(${args[1]}))`;
			case "copy":
				// Deep: nested rows and value-struct elements get their own
				// copies (scalars and strings are identity under `__copy`).
				return `__copy(${list})`;
			case "add":
				// `xs + ys`: a fresh array of copies, like `copy`.
				return `__copy(${list}.concat(${args[0]}))`;
			case "mul":
				// `xs * n`: `n` copies of `xs` (none for n < 1).
				return `((xs, n) => { const o = []; for (let i = 0; i < Number(n); i++) o.push(...__copy(xs)); return o; })(${list}, ${args[0]})`;
		}
		return unsupported(`array.${name}`);
	}

	// Supported System-library receivers map onto their JS representations.
	// This must precede the generic `to_string` fallback: StringBuilder's
	// `to_string` is a take, not a rendering.
	if (native_type === "List") {
		// A `Box<T>` element aliases on read (unlike value elements, which
		// copy on every store and read), so `.slice()` would share the boxes:
		// clone them, as the native `List.copy()` does.
		if ((name === "copy" || name === "to_array") && list_elements_are_boxes(target_stamp, status)) {
			return `__copy(${expr(target, status)})`;
		}
		// A list on a generic-argument wrapper (`List<string?>`): its slots
		// hold wrapper objects, the array their values.
		if (name === "to_array" && access.unwrap_to_array) {
			return `${expr(target, status)}.map((w) => __copy(w.value))`;
		}
		if (name === "contains" && access.params.length === 1) {
			return list_search("some", target_stamp, expr(target, status), access.params[0], status);
		}
		if (name === "index_of" && access.params.length === 1) {
			const list = expr(target, status);
			return `BigInt(${list_search("findIndex", target_stamp, list, access.params[0], status)})`;
		}
		if (name === "sort") {
			const struct = list_element_struct(target_stamp, status);
			const cmp = struct?.functions.find((f) => f.name === "cmp");
			const before = cmp ? `${user_method_label(struct!, cmp)}(__a, __b) < 0n` : "__a < __b";
			return `__list_sort_by(${expr(target, status)}, (__a, __b) => ${before})`;
		}
		const mapped = list_method(name, expr(target, status), stored_args(access.params, status));
		if (mapped !== undefined) return mapped;
	}
	if (name === "get" && (native_type === "Set" || native_type === "Map")) {
		const stored = container_type_arg(target_stamp, native_type === "Map" ? 1 : 0, status);
		const [key] = stored_args(access.params, status);
		return `__get_or_zero(${expr(target, status)}, ${key}, () => (${zeroed_value(stored, status)}))`;
	}
	if (native_type === "Set") {
		const mapped = set_method(name, expr(target, status), stored_args(access.params, status));
		if (mapped !== undefined) return mapped;
	}
	if (native_type === "Map") {
		const mapped = map_method(name, expr(target, status), stored_args(access.params, status));
		if (mapped !== undefined) return mapped;
	}
	if (native_type === "StringBuilder") {
		const mapped = string_builder_method(name, expr(target, status), args);
		if (mapped !== undefined) return mapped;
	}
	if (native_type === "BigInt") {
		const mapped = bigint_method(name, expr(target, status), args);
		if (mapped !== undefined) return mapped;
	}
	if (native_type === "StableList") {
		const mapped = stable_list_method(
			name,
			expr(target, status),
			stored_args(access.params, status),
		);
		if (mapped !== undefined) return mapped;
	}
	// The slot buffers back the linked/chunked containers; JS arrays stand in
	// for the native slab (see `buffer_method`).
	if (is_buffer_type(target_type)) {
		const mapped = buffer_method(name, expr(target, status), args, {
			class_elements: is_class_buffer_type(target_type),
			...buffer_zero(target),
		});
		if (mapped !== undefined) return mapped;
	}

	// `Task.result()` returns `T ! Cancelled` (composed with a fallible
	// task's own errors): a synchronous task is never cancelled, so it is
	// the stored value wrapped as ok, or its own failure widened into the
	// composed set.
	if (native_type === "Task" && name === "result" && !access.is_static) {
		return task_result_js(target_stamp, access.type?.name, expr(target, status), status);
	}

	// Concurrency primitives run synchronously (see `concurrency_method`).
	const concurrency = concurrency_method(native_type, name, expr(target, status), args, false);
	if (concurrency !== undefined) return concurrency;

	// A user struct method (this also covers a devirtualized trait call: the
	// concrete method wins over the generic rendering fallback).
	const struct = structs_named(status.structs, receiver_class).at(0);
	// Library code sits outside the function a local struct is declared in, so
	// it reaches the struct's methods through the value.
	if (struct && status.in_library_code && !is_file_scope(struct, status)) {
		return call_with_refs(status, access.params, access.ref_param_indices, (arg_exprs) =>
			dispatch_call(target, name, arg_exprs, status),
		);
	}
	if (struct) {
		return call_with_refs(
			status,
			access.params,
			access.ref_param_indices,
			(arg_exprs) =>
				`${user_call_label(struct, receiver_class, name, access.mangled_name)}(${[expr(target, status), ...arg_exprs].join(", ")})`,
		);
	}

	// Primitive `hash()` (string.hash for strings, identity for ints) — the integer
	// containers hash natively in JS, so only direct user calls land here.
	if (name === "hash" && target_kind === "int") {
		return `BigInt.asUintN(64, ${expr(target, status)})`;
	}

	// A System-library instance method, lowered from its Nomen body (e.g.
	// `Chars`/`Json` readers). The natively modeled containers returned above.
	const library_struct = status.library_structs.find(
		(s) => s.name === receiver_class && !is_native_library_type(s.name),
	);
	const library_func =
		library_struct && library_method(library_struct, name, args.length, false, access.mangled_name);
	if (library_struct && library_func) {
		const call = call_with_refs(status, access.params, access.ref_param_indices, (arg_exprs) =>
			library_method_call(library_struct, library_func, target, arg_exprs, status),
		);
		if (!is_slot_borrow(name)) return call;
		// A `ref` binding takes the address; anywhere else reads the slot.
		if (status.slot_address_of !== access) return `__slot_value(${call})`;
		status.slot_address_of = undefined;
		return call;
	}

	if (name === "to_bits" && (target_type === "float" || target_type === "float64")) {
		return `__float_to_bits(${expr(target, status)})`;
	}
	if (name === "to_bits" && target_type === "float32") {
		return `__float32_to_bits(${expr(target, status)})`;
	}

	if (name === "to_string") {
		return `__to_string(${expr(target, status)})`;
	}

	// A trait-typed receiver with no compile-time devirtualization (`Shape a`
	// inside a function): dispatch on the value's runtime `$type` table.
	if (status.traits.some((t) => t.name === target_type || t.name === receiver_class)) {
		return call_with_refs(status, access.params, access.ref_param_indices, (arg_exprs) =>
			dispatch_call(target, name, arg_exprs, status),
		);
	}

	return unsupported(`${target_type}.${name}`);
}

/** A call through the value's runtime method table (`$type`). */
function dispatch_call(
	target: BaseNode,
	name: string,
	args: string[],
	status: BuildStatus,
): string {
	return `__dispatch(${[expr(target, status), JSON.stringify(name), ...args].join(", ")})`;
}

function is_file_scope(struct: StructNode, status: BuildStatus): boolean {
	return (status.root as RootNode).statements.includes(struct);
}

/** The zero value a freshly grown Buffer slot holds, and whether loads must
 *  copy: struct/enum slots have value semantics, scalars and strings don't. */
function buffer_zero(target: BaseNode): { zero: string; copy_loads: boolean } {
	const type = stamped_type(target);
	const element_name = buffer_element_name(type);
	const info = element_name ? get_built_in_type(element_name) : undefined;
	const is_class = is_class_buffer_type(type?.name ?? "");
	if (is_class) return { zero: "null", copy_loads: false };
	switch (info?.kind) {
		case "int":
			return { zero: "0n", copy_loads: false };
		case "float":
			return { zero: "0", copy_loads: false };
		case "bool":
			return { zero: "false", copy_loads: false };
		case "string":
		case "char":
			return { zero: '""', copy_loads: false };
		default:
			// A struct/enum slot: no generic zero object, and loads copy so a
			// slot and its binding never alias.
			return { zero: "undefined", copy_loads: true };
	}
}

/** `Buffer_int` → `int`, `Buffer<T>` → `T`, `HandleBuffer_Animal` → `Animal`. */
function buffer_element_name(type: { name: string; type_args?: { name: string }[] } | undefined) {
	const arg = type?.type_args?.[0];
	if (arg) return arg.name;
	const name = type?.name ?? "";
	for (const prefix of ["HandleBuffer_", "Buffer_"]) {
		if (name.startsWith(prefix)) return name.slice(prefix.length);
	}
	return undefined;
}

/** `System.Utf8` over the JS string model (code units, not bytes): decoding
 *  advances one code unit for BMP text and two for astral characters. */
function utf8_call(name: string, args: string[]): string {
	switch (name) {
		case "decode_at":
			return `__utf8_decode(${args[0]}, ${args[1]})`;
		case "width_at":
			return `__utf8_decode(${args[0]}, ${args[1]}).byte_length`;
		case "encode":
			return `__utf8_encode(${args[0]})`;
		case "char_count":
			return `BigInt([...${args[0]}].length)`;
	}
	return unsupported(`Utf8.${name}`);
}

/** `System.Time` reads and sleeps, mapped onto JS clock/sleep primitives. The rest of it is
 *  lowered from its Nomen body. */
function time_call(name: string, args: string[]): string | undefined {
	switch (name) {
		case "now_ms":
			return "BigInt(Date.now())";
		case "now_ns":
			return "(BigInt(Date.now()) * 1000000n)";
		case "now_unix":
			return "BigInt(Math.floor(Date.now() / 1000))";
		case "sleep_ms":
			return `__sleep_ms(${args[0]})`;
	}
	return undefined;
}

/** Container stores copy value structs (MEMORY.md: a copy into a container
 *  slot is independent). Scalars/strings are identity under `__copy`. */
function stored_args(args: BaseNode[], status: BuildStatus): string[] {
	return args.map((arg) =>
		copy_if_value_struct(expr(arg, status), stamped_type(arg)?.name, status),
	);
}

/** The tuple struct a `Task.all` call's `Task<[A, B]>` result holds. */
function task_all_tuple(
	type: { name: string; type_args?: { name: string }[] } | undefined,
): string | undefined {
	const arg = type?.type_args?.[0]?.name;
	if (arg?.startsWith("_Tuple_")) return arg;
	const at = type?.name.indexOf("_Tuple_") ?? -1;
	return at >= 0 ? type!.name.slice(at) : undefined;
}

function unsupported(what: string): string {
	// A valid program reached a library/raw feature the JS backend does not
	// model: warn and continue rather than aborting the whole run.
	return `__skip(${JSON.stringify(what)})`;
}

/** The element type of a `List<T>` receiver: the stamped type argument, or
 *  the List mono's source argument. */
function list_element_name(list_type: Type | undefined, status: BuildStatus): string {
	return container_type_arg(list_type, 0, status)?.name ?? "";
}

/** A container receiver's type argument at `index`. */
function container_type_arg(
	type: Type | undefined,
	index: number,
	status: BuildStatus,
): Type | undefined {
	const mono = type?.type_args?.length
		? undefined
		: [...status.structs, ...status.library_structs].find((s) => s.name === type?.name);
	return type?.type_args?.[index] ?? mono?.source_type_args?.[index];
}

function list_element_struct(
	list_type: Type | undefined,
	status: BuildStatus,
): StructNode | undefined {
	const elem = list_element_name(list_type, status);
	return [...status.structs, ...status.library_structs].find(
		(s) => s.name === elem && !s.is_simple_type,
	);
}

/**
 * `List<T>.contains(v)` and `index_of(v)`: a search with the element's `==` —
 * the struct's own `eq`/`ne` (`#op_eq`, `Equatable`), tag + payload for an
 * enum, and strict equality for the built-ins (bigint, string, bool).
 */
function list_search(
	method: "some" | "findIndex",
	list_type: Type | undefined,
	list: string,
	value: BaseNode,
	status: BuildStatus,
): string {
	const elem = list_element_name(list_type, status);
	const v = expr(value, status);
	const struct = list_element_struct(list_type, status);
	const eq = struct?.functions.find((f) => f.name === "eq");
	const ne = struct?.functions.find((f) => f.name === "ne");
	let test = "(__x === __v)";
	if (eq) test = `${user_method_label(struct!, eq)}(__x, __v)`;
	if (!eq && ne) test = `(!${user_method_label(struct!, ne)}(__x, __v))`;
	if (status.enums.some((e) => e.name === elem)) test = "__enum_eq(__x, __v)";
	return `((__v) => ${list}.${method}((__x) => ${test}))(${v})`;
}

/** Whether a `List<T>` receiver's elements are `Box<T>`s. */
function list_elements_are_boxes(list_type: Type | undefined, status: BuildStatus): boolean {
	return is_box_type(list_element_name(list_type, status), [
		...status.structs,
		...status.library_structs,
	]);
}

/** `t.result()` on the JS backend — see the call site. */
function task_result_js(
	task_type: Type | undefined,
	result_type: string | undefined,
	task: string,
	status: BuildStatus,
): string {
	const find_enum = (n?: string) => (n ? status.enums.find((e) => e.name === n) : undefined);
	const out = find_enum(result_type);
	const ok_field = out?.cases.find((c) => c.name === "ok")?.params[0]?.name ?? "value";
	const out_fail = out?.cases.find((c) => c.name === "fail");
	const out_fail_field = out_fail?.params[0]?.name ?? "err";
	const task_struct = task_type?.type_args?.length
		? undefined
		: [...status.structs, ...status.library_structs].find((s) => s.name === task_type?.name);
	const stored = find_enum((task_type?.type_args?.[0] ?? task_struct?.source_type_args?.[0])?.name);
	// A flattened task: the stored failure wraps in its origin case of the
	// composed set. Anything else (an infallible task, or an anonymous error
	// set that stays whole inside T) is the value, wrapped as ok.
	const fallible =
		!!stored?.checked &&
		(stored.template_name === "Result" || stored.template_name === "UnitResult");
	const stored_err = fallible ? stored!.cases.find((c) => c.name === "fail")?.params[0] : undefined;
	const composed = find_enum(out_fail?.params[0]?.type.name);
	const member_tag =
		composed?.cases.findIndex((c) => c.params[0]?.type.name === stored_err?.type.name) ?? -1;
	const member = stored_err && member_tag >= 0 ? composed!.cases[member_tag] : undefined;
	// A composed stored set (`out T ! A, B`): each member re-tags into the
	// matching member of the flattened set.
	const stored_set = find_enum(stored_err?.type.name);
	if (!member && composed && stored_set?.is_composed_error_set) {
		const arms = stored_set.cases.map((c) => {
			const p = c.params[0];
			const tag = composed.cases.findIndex((o) => o.params[0]?.type.name === p?.type.name);
			const field = composed.cases[tag]?.params[0]?.name;
			return `(__e) => ({ $tag: ${tag}, ${field}: __e.${p?.name} })`;
		});
		return `((__tr) => __tr.$tag === 0 ? __tr : { $tag: 1, ${out_fail_field}: [${arms.join(", ")}][__tr.${stored_err!.name}.$tag](__tr.${stored_err!.name}) })(__task_result(${task}))`;
	}
	// The task's own error IS the result's (`out int ! Cancelled`): its stored
	// result already has the result's shape.
	if (stored_err && stored_err.type.name === out_fail?.params[0]?.type.name) {
		return `__task_result(${task})`;
	}
	if (!member) {
		const has_value = !!out?.cases.find((c) => c.name === "ok")?.params.length;
		return has_value ? `({ $tag: 0, ${ok_field}: __task_result(${task}) })` : `({ $tag: 0 })`;
	}
	return `((__tr) => __tr.$tag === 0 ? __tr : { $tag: 1, ${out_fail_field}: { $tag: ${member_tag}, ${member.params[0].name}: __tr.${stored_err!.name} } })(__task_result(${task}))`;
}

/** `int.parse(s)`, `uint8.parse_or_null(s)`, `float.parse(s)`, for every number type. */
function number_parse_call(type: string, name: string, text: string): string | undefined {
	const suffix = name === "parse" ? "" : "_or_null";
	if (type === "float" || type === "float64") return `__parse_float${suffix}(${text})`;
	if (type === "float32") return `__parse_float32${suffix}(${text})`;
	const integer = /^(u?)int(\d*)$/.exec(type);
	if (!integer) return undefined;
	return `__parse_int${suffix}(${text}, ${integer[2] || 64}, ${!integer[1]})`;
}
