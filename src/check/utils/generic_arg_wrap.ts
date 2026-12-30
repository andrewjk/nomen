import { element_copy_struct } from "../../build_common/element_copy.ts";
import { layout_struct_size } from "../../build_common/layout.ts";
import { type_arg_needs_wrapper, type_arg_wrapper_name } from "../../build_common/mono_name.ts";
import { is_nullable_flagged_type } from "../../build_common/nullable_scalar.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import AccessFieldNode from "../../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../../nodes/AccessNode.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import { child_nodes } from "../../nodes/child_nodes.ts";
import DeclarationNode from "../../nodes/DeclarationNode.ts";
import FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import FunctionNode from "../../nodes/FunctionNode.ts";
import NullAccessNode from "../../nodes/NullAccessNode.ts";
import ParameterNode from "../../nodes/ParameterNode.ts";
import ReturnNode from "../../nodes/ReturnNode.ts";
import type RootNode from "../../nodes/RootNode.ts";
import { set_resolved_function } from "../../nodes/set_resolved_function.ts";
import StructNode from "../../nodes/StructNode.ts";
import Type from "../../nodes/Type.ts";
import ValueNode from "../../nodes/ValueNode.ts";
import {
	bind_and_check_trait_defaults,
	check_late_method,
	monomorphize,
} from "../check_function_call_node.ts";
import check_node from "../check_node.ts";
import type CheckStatus from "../CheckStatus.ts";
import add_visible_struct from "./add_visible_struct.ts";
import { array_elements_copyable } from "./copy_synthesis.ts";
import { declares_mv_shallow, slot_requires_mv } from "./mv_rule.ts";
import { type_owns_heap } from "./ownership.ts";
import resolve_declared_type from "./resolve_declared_type.ts";
import { clone_type } from "./tuple_struct.ts";
import { WRAPPED, wrapped_type_arg } from "./wrapped_args.ts";

export { wrapped_type_arg };

/**
 * Nullable and array type arguments (`List<int?>`, `Channel<string[]>`).
 *
 * A generic substitutes its type parameters by NAME, so a `?` or `[]` on the
 * argument would be dropped — and a nullable scalar or struct is not even one
 * value in the backends (it travels with a `_has` flag), so a raw body could
 * not receive it as one `T`. Such an argument instantiates the generic on a
 * generated struct wrapping it instead (`int?` → `_Wrap_int_opt
 * { var int? value }`, `int[]` → `_Wrap_Arr_int { mv Array<int> value }`): every
 * generic body, Nomen or raw, sees an ordinary struct, a path all three
 * backends already handle (ownership included — an owning element makes the
 * wrapper `mv`).
 *
 * The user never sees the wrapper: the checker wraps a value going into a
 * `T` slot of an instantiation (an argument, a field store) and unwraps one
 * coming out (a call result, a field read), so `List<int?>.push(null)` and
 * `const v = list.at(0)` (an `int?`) read as written.
 */

/** Wrapper struct names whose field owns heap memory (an `mv` wrapper). */
const OWNING = new Set<string>();

/** The wrapper structs generated for each program, by name. */
const CREATED = new WeakMap<RootNode, Map<string, StructNode>>();

/**
 * The type a generic is instantiated on for argument `arg`: the wrapper
 * struct's type for a nullable or array argument, `arg` itself otherwise.
 */
export function wrap_type_arg(generic_name: string, arg: Type, status: CheckStatus): Type {
	// `Array<int?>` stores wrapper slots (wrap_nullable_array_elements); any
	// other Array argument is the element itself.
	if (generic_name === "Array") {
		if (!arg.is_nullable || arg.is_array || !nullable_element_needs_slot(arg, status)) return arg;
		return wrap_type_arg("List", arg, status);
	}
	if (!type_arg_needs_wrapper(generic_name, arg)) return arg;
	const inner = clone_type(arg);
	inner.is_ref = false;
	inner.is_view = false;
	inner.is_const_ref = false;
	// A type declared in a function may have been labelled apart (`run_P`).
	inner.name = resolve_declared_type(inner.name, status, inner.qualifier)?.name ?? inner.name;
	// A stored array owns its buffer: a type argument's array is a heap array
	// (`int[]` and `Array<int>` name the same thing here).
	if (inner.is_array && inner.storage_kind !== "heap_array" && !inner.length) {
		inner.storage_kind = "heap_array";
	}
	const struct = get_or_create_wrapper_struct(inner, status);
	if (!WRAPPED.has(struct.name)) WRAPPED.set(struct.name, inner);
	return new Type(struct.name);
}

/**
 * Note the struct a `ref T?` parameter is passed as, if the type's null flag
 * is kept beside its value (build_common/wrap_ref_nullables.ts).
 */
export function stamp_null_wrapper(param: ParameterNode, status: CheckStatus): void {
	const type = param.type;
	param.null_wrapper = undefined;
	if (!type.is_ref || !type.is_nullable || type.is_array || param.is_self_param) return;
	const inner = clone_type(type);
	inner.is_ref = false;
	inner.is_const_ref = false;
	if (!is_nullable_flagged_type(inner, status)) return;
	param.null_wrapper = get_or_create_wrapper_struct(inner, status).name;
}

/**
 * The generated wrapper struct for `inner`: `_Wrap_<inner>` with one public
 * field `value` and an auto-style `#init` (an owning element makes it `mv`
 * and its field `mv value`) — an ordinary struct to the backends, unlike a
 * tuple struct, which carries literal-specific ownership special cases.
 */
export function get_or_create_wrapper_struct(
	inner: Type,
	status: CheckStatus,
	name = type_arg_wrapper_name(inner),
): StructNode {
	const existing = structs_named(status.structs, name).at(0);
	if (existing) return existing;
	// Each function body checks with its own struct table, so one made for
	// another body isn't in this one.
	const root = status.stack[0] as RootNode | undefined;
	const made = root && CREATED.get(root)?.get(name);
	if (made) {
		add_visible_struct(made, status);
		status.types.push(name);
		return made;
	}
	// A dynamic array owns its buffer too (check_struct_node's Copyable
	// verifier counts a heap-array field as owning).
	const is_heap_array = inner.storage_kind === "heap_array";
	const mv_field = slot_requires_mv(inner, status) || declares_mv_shallow(inner, status);
	const owns = is_heap_array || mv_field;
	const field = new DeclarationNode(0, "pub", mv_field ? "mv" : "var", "value", clone_type(inner));
	const struct = new StructNode(0, "private", name, [], [field], []);
	struct.is_synthetic = true;
	struct.is_owning = is_heap_array || type_owns_heap(inner, status);
	if (owns) OWNING.add(name);
	// The same constructor a plain struct's auto `#init` is (check_struct_node
	// build_auto_init): static, one parameter per field — the backends
	// marshal it like any struct constructor.
	const param = new ParameterNode(-1, field.name, field.type);
	if (owns) param.is_moved = true;
	const init = new FunctionNode(-1, "private", "#init", new Type(name), [param]);
	init.is_synthesized_init = true;
	init.is_static = true;
	struct.functions.push(init);
	add_visible_struct(struct, status);
	status.types.push(name);
	if (root) {
		if (!CREATED.has(root)) CREATED.set(root, new Map());
		CREATED.get(root)!.set(name, struct);
	}
	// A non-owning wrapper around a nullable scalar/simple enum is never a
	// trait object (the user cannot name it) and has no destroy pass that
	// reads the constructed-stamp word: drop the leading vtable word so an
	// `int?[]` slot is the value+flag pair rather than 24 bytes. Keep the
	// header when the remaining layout would be one word (<= 8 bytes): the
	// aarch64 raw generic bodies use `T_SIZE > 8` as the value-struct test.
	if (!owns && !is_heap_array) {
		struct.is_headerless = true;
		if (layout_struct_size(name, status) <= 8) struct.is_headerless = false;
	}
	if (root) place_wrapper(root, struct, inner, status);
	// A nullable key (`Set<int?>`, `Map<string?, V>`) needs the wrapper to
	// hash and compare: it conforms to Hashable/Equatable exactly when the
	// inner type does, and the derived bodies (null-aware for a nullable
	// field) bind now — the wrapper materializes mid-check.
	const DERIVES = ["Hashable", "Equatable"];
	const inner_struct = structs_named(status.structs, inner.name).find((s) => !s.is_generic);
	if (!inner.is_array && DERIVES.every((t) => inner_struct?.traits.includes(t))) {
		struct.traits.push(...DERIVES);
		bind_and_check_trait_defaults(struct, status);
	}
	// An owning wrapper deep-copies its value, so a container of it can copy
	// its slots (`List<string?>.copy()` rebuilds each through `T_copy`).
	if (
		owns &&
		!struct.functions.some((f) => f.name === "copy") &&
		wrapped_value_copyable(inner, status)
	) {
		const copy = build_wrapper_copy(struct, inner);
		struct.functions.push(copy);
		// The compiler wrote this copy, so it is the wrapper's deep copy.
		struct.traits.push("Copyable");
		check_late_method(copy, struct, status);
	}
	return struct;
}

/**
 * Whether `List.to_array()` on a list instantiated on wrapper `name` can
 * return the array of the wrapped values: the wrapper copies (so each slot
 * gets its own value) and its `value` is laid out exactly like that array's
 * element, right after the wrapper's vtable word — a non-nullable heap array
 * (a row pointer, so `List<int[]>` gives `int[][]`). A nullable element has
 * no array form: arrays can't hold nullable values.
 */
export function wrapper_unwraps_to_array(name: string | undefined, structs: StructNode[]): boolean {
	const inner = wrapped_type_arg(name);
	if (!inner || !element_copy_struct(name, structs)) return false;
	return inner.storage_kind === "heap_array" && !inner.is_nullable && !inner.is_nullable_array;
}

/** The array type `List.to_array()` returns for a wrapper the list is
 *  instantiated on (see wrapper_unwraps_to_array): `T[][]` for `T[]`. */
export function unwrapped_array_type(name: string): Type {
	const row = clone_type(wrapped_type_arg(name)!);
	row.is_ref = false;
	const outer = new Type(row.name);
	outer.storage_kind = "heap_array";
	outer.elem = row;
	return outer;
}

/** Whether a wrapper's `value` of type `inner` has a deep `.copy()`: a
 *  string, an `Array<T>` whose elements copy, or a struct with its own
 *  `copy()` — present or behind a `?`. */
function wrapped_value_copyable(inner: Type, status: CheckStatus): boolean {
	if (inner.elem) return false;
	if (inner.storage_kind === "heap_array") return array_elements_copyable(inner, status);
	if (inner.is_array) return false;
	if (inner.name === "string") return true;
	return !!element_copy_struct(inner.name, status.structs);
}

/** `pub func copy = (self, out _Wrap_X) { return _Wrap_X(self.value.copy()) }`,
 *  with `?.copy()` for a nullable value (null copies to null). */
function build_wrapper_copy(struct: StructNode, inner: Type): FunctionNode {
	const self = new ParameterNode(-1, "self", new Type(struct.name));
	self.is_self_param = true;
	const value = new AccessNode(-1, new ValueNode(-1, "self"), new AccessFieldNode(-1, "value"));
	const nullable = inner.is_nullable || inner.is_nullable_array;
	const copied = nullable
		? new NullAccessNode(-1, value, new AccessFunctionCallNode(-1, "copy"))
		: new AccessNode(-1, value, new AccessFunctionCallNode(-1, "copy"));
	// A nullable copy is bound first and moved in explicitly: the null
	// chain's fresh array is otherwise a temp the backends also free.
	const statements: BaseNode[] = [];
	const ctor = new FunctionCallNode(-1, struct.name, new Type(struct.name), [copied]);
	if (nullable) {
		statements.push(new DeclarationNode(-1, "private", "const", "_copied", undefined, copied));
		const moved = new ValueNode(-1, "_copied");
		moved.is_moved = true;
		ctor.params = [moved];
		ctor.move_param_indices = [0];
	}
	statements.push(new ReturnNode(-1, ctor));
	const fn = new FunctionNode(-1, "pub", "copy", new Type(struct.name), [self], statements);
	fn.namespace = struct.namespace;
	fn.file_id = struct.file_id;
	return fn;
}

/**
 * Nullable array ELEMENTS (`int?[]`, `Array<string?>`, `Color?[4]`). An array
 * slot is one `T`, but a nullable scalar, enum, struct or string is a value
 * plus a null flag, so the array is stored as an array of the same wrapper
 * struct a `List<int?>` is instantiated on (`_Wrap_int_opt { var int? value }`).
 * Every backend already lays out, copies and frees struct-element arrays; the
 * checker wraps values going into a slot (literals, `set`, `with`) and unwraps
 * reads (`at`, `for … of`), so the user only ever sees `int?`.
 *
 * Rewrites `type` in place (idempotent): its element name becomes the
 * wrapper and its element `?` is dropped. A class or trait element keeps its
 * in-band null (a null pointer), as does a `func?`.
 */
export function wrap_nullable_array_elements(type: Type, status: CheckStatus): void {
	if (!type.is_array || !type.is_nullable || type.is_pointer || type.elem) return;
	if (!nullable_element_needs_slot(type, status)) return;
	const elem = new Type(type.name);
	elem.is_nullable = true;
	if (type.type_args?.length) elem.type_args = type.type_args.map((a) => clone_type(a));
	const wrapper = wrap_type_arg("List", elem, status);
	type.name = wrapper.name;
	type.is_nullable = false;
	type.type_args = undefined;
	materialize_slot_array(wrapper.name, status);
}

/** The `Array_<wrapper>` mono serves the slot reads (`at`, `for … of`)
 *  whatever the array's storage, so it is materialized with the type. */
function materialize_slot_array(wrapper: string, status: CheckStatus): void {
	const array_struct = structs_named(status.structs, "Array").at(0);
	if (array_struct?.is_generic) monomorphize(array_struct, [new Type(wrapper)], status);
}

/**
 * A NESTED array's nullable elements: a nullable leaf (`int?[][]`, the
 * innermost row `Array<int?>`) stores wrapper slots like a flat array, and a
 * nullable ROW (`Array<Array<int>?>`) makes its level an array of row
 * wrappers (`_Wrap_Arr_int_opt { var Array<int>? value }`), which a struct
 * array already lays out, copies and frees. Rewrites the chain in place.
 */
export function wrap_nested_nullable_elements(type: Type, status: CheckStatus): void {
	const elem = type.elem;
	if (!type.is_array || !elem) return;
	if (elem.elem) wrap_nested_nullable_elements(elem, status);
	else wrap_nullable_array_elements(elem, status);
	if (elem.is_nullable_array) {
		const row = clone_type(elem);
		row.is_ref = false;
		row.is_const_ref = false;
		const wrapper = wrap_type_arg("List", row, status);
		type.name = wrapper.name;
		type.elem = undefined;
		type.type_args = undefined;
		type.is_nullable = undefined;
		materialize_slot_array(wrapper.name, status);
		return;
	}
	type.name = elem.name;
	type.type_args = elem.type_args;
}

/** Whether a nullable array element of `type`'s element name is stored in a
 *  wrapper slot (see wrap_nullable_array_elements). */
function nullable_element_needs_slot(type: Type, status: CheckStatus): boolean {
	const name = type.name;
	if (!name || name === "func" || name === "null" || name === "tuple" || name === "anon_enum") {
		return false;
	}
	if (type.tuple_types?.length || WRAPPED.has(name)) return false;
	if (status.traits.some((t) => t.name === name)) return false;
	const struct = structs_named(status.structs, name).at(-1);
	if (struct) return !struct.is_class;
	return true;
}

/** The element type an array of wrapper slots stands for (`int?` for
 *  `_Wrap_int_opt[]`), or undefined for any other type. */
export function nullable_slot_element(type: Type | undefined): Type | undefined {
	if (!type?.is_array || type.elem || type.is_nullable) return undefined;
	const inner = wrapped_type_arg(type.name);
	if (inner?.is_nullable_array) return inner;
	return (inner?.is_nullable || inner?.named_type) && !inner.is_array ? inner : undefined;
}

/** The struct that holds an element of a named type (named_types.ts), whose base is `inner`. */
export function named_slot_struct(name: string, inner: Type, start: number): StructNode {
	WRAPPED.set(name, inner);
	const owns = inner.name === "string";
	if (owns) OWNING.add(name);
	const field = new DeclarationNode(start, "pub", owns ? "mv" : "var", "value", clone_type(inner));
	const struct = new StructNode(start, "pub", name, [], [field], []);
	struct.is_synthetic = true;
	struct.is_owning = owns;
	return struct;
}

/**
 * Wrap a value going into a nullable-element array slot (a literal element,
 * see wrap_nullable_array_elements): `null` → `_Wrap_int_opt(null)`. The
 * wrapper's constructor checks the value against the element type, and an
 * `mv` on it moves into the wrapper.
 */
export function wrap_slot_value(value: BaseNode, wrapper: string): BaseNode {
	if (value.node_type === "func_call" && (value as FunctionCallNode).name === wrapper) return value;
	const wrapped = new FunctionCallNode(value.start, wrapper, undefined, [value]);
	if (OWNING.has(wrapper) && value.node_type === "value" && (value as ValueNode).is_moved) {
		wrapped.move_param_indices = [0];
	}
	return wrapped;
}

/**
 * Wrap each argument of a call into an instantiation that binds a wrapped
 * `T` parameter: `list.push(null)` → `list.push(_Wrap_int_opt(null))`. The
 * wrapper's constructor then checks the argument against the real type
 * (`int?`), so `null`, an `int` and an `int?` are all accepted, and a `mv`
 * on the argument moves into the wrapper. A wrapper type only ever comes
 * from an instantiation (no source spells `_Wrap_…`), so the parameter type
 * alone marks the slot.
 */
export function wrap_generic_call_args(
	node: FunctionCallNode | AccessFunctionCallNode,
	func: FunctionNode,
): void {
	const self_offset = func.params[0]?.is_self_param ? 1 : 0;
	wrap_args_for_params(func.params.slice(self_offset), node);
}

/**
 * Wrap the arguments of `node` bound to wrapper-typed `params` (in order):
 * a generic call's (wrap_generic_call_args) or a generic enum case
 * construction's (`Option<int?>.some(null)` → `.some(_Wrap_int_opt(null))`).
 */
export function wrap_args_for_params(
	params: ParameterNode[],
	node: { params: BaseNode[]; move_param_indices?: number[] },
): void {
	for (let i = 0; i < node.params.length; i++) {
		const param = params[i];
		if (!param || param.is_variadic || param.is_self_param) continue;
		const type = param.type;
		if (
			type.is_array ||
			type.is_nullable ||
			type.is_nullable_array ||
			!wrapped_type_arg(type.name)
		) {
			continue;
		}
		const arg = node.params[i];
		if (arg.node_type === "func_call" && (arg as FunctionCallNode).name === type.name) continue;
		const wrapped = new FunctionCallNode(arg.start, type.name, undefined, [arg]);
		const moves = node.move_param_indices;
		if (moves?.includes(i)) {
			// The transfer moves onto the wrapper's constructor — only an
			// owning wrapper takes `mv value`; a copy wrapper (`int?`) just
			// drops the keyword, as a generic body's `mv T` on a scalar does.
			node.move_param_indices = moves.filter((m) => m !== i);
			if (OWNING.has(type.name)) wrapped.move_param_indices = [0];
		}
		node.params[i] = wrapped;
	}
}

/**
 * A function passed where the signature binds a `T` to a wrapper
 * (`apply<int, int?>(3, (x) => null)`): it takes and returns the wrapper, as the
 * generic body does. A lambda opens with its parameters unwrapped and wraps what
 * it returns; any other function is called from a lambda that does.
 */
export function wrap_func_argument(
	arg: BaseNode,
	signature: ParameterNode[],
	result: Type | undefined,
	status: CheckStatus,
): BaseNode {
	const wrapper = (type: Type | undefined) =>
		type && !type.is_array && !type.is_nullable && wrapped_type_arg(type.name) ? type : undefined;
	if (!wrapper(result) && !signature.some((p) => wrapper(p.type))) return arg;
	if (arg.node_type !== "func") {
		if (arg.node_type !== "value") return arg;
		const names = signature.map(() => `_arg_${status.var_name_counter.value++}`);
		const call = new FunctionCallNode(
			arg.start,
			(arg as ValueNode).value,
			undefined,
			names.map((name) => new ValueNode(arg.start, name)),
		);
		const lambda = new FunctionNode(
			arg.start,
			"private",
			"",
			new Type(""),
			names.map((name) => new ParameterNode(arg.start, name, new Type(""))),
			[result?.name && result.name !== "void" ? new ReturnNode(arg.start, call) : call],
		);
		lambda.is_arrow_body = true;
		arg = lambda;
	}
	const lambda = arg as FunctionNode;
	if (lambda.params.length === signature.length) {
		for (const [i, { type }] of signature.entries()) {
			const written = lambda.params[i].type;
			if (!wrapper(type) || !written.name) continue;
			if (wrap_type_arg("", written, status).name !== type.name) continue;
			lambda.params[i].type = type;
			unwrap_lambda_param(lambda, i, status);
		}
	}
	const wrapped = wrapper(result);
	const written = lambda.return_type;
	if (wrapped && (!written.name || wrap_type_arg("", written, status).name === wrapped.name)) {
		if (written.name) lambda.return_type = wrapped;
		for (const statement of lambda.statements) wrap_returns(statement, wrapped.name!);
	}
	return lambda;
}

function wrap_returns(node: BaseNode, wrapper: string): void {
	if (node.node_type === "func") return;
	if (node.node_type === "return") {
		const ret = node as ReturnNode;
		if (ret.value) ret.value = wrap_slot_value(ret.value, wrapper);
		return;
	}
	for (const child of child_nodes(node)) wrap_returns(child, wrapper);
}

/** Give a lambda's untyped parameters the types of the signature it is passed to. */
export function take_lambda_param_types(
	lambda: FunctionNode,
	signature: ParameterNode[],
	status: CheckStatus,
): void {
	if (lambda.params.length !== signature.length) return;
	for (const [i, expected] of signature.entries()) {
		const param = lambda.params[i];
		if (!param.type.name && expected.type.name) {
			param.type = expected.type;
			param.type_start = expected.type_start;
			param.is_moved ||= expected.is_moved;
			param.type_is_inferred = true;
			unwrap_lambda_param(lambda, i, status);
		}
		if (expected.func_params && !param.func_params) {
			// A nested func parameter carries its own signature: copy it so the
			// lambda body can call through it.
			param.func_params = expected.func_params;
			param.func_return_type = expected.func_return_type;
		}
	}
}

/**
 * A lambda parameter that took a wrapper type from the signature it is passed
 * to (`List<int?>.sort_by((a, b) => …)`): the parameter gets a hidden name and
 * the body opens with `const a = <hidden>.value`, so it sees the real type.
 */
function unwrap_lambda_param(func: FunctionNode, index: number, status: CheckStatus): void {
	const param = func.params[index];
	const inner = param.type.is_array ? undefined : wrapped_type_arg(param.type.name);
	if (!inner) return;
	const name = param.name;
	param.name = `_wrapped_${status.var_name_counter.value++}`;
	const field = new AccessFieldNode(param.start, "value", clone_type(inner));
	field.generic_unwrap = true;
	const slot = new ValueNode(param.start, param.name, clone_type(param.type));
	const read = new AccessNode(param.start, slot, field);
	func.statements.unshift(
		new DeclarationNode(param.start, "private", "const", name, undefined, read),
	);
}

/**
 * Unwrap a `T` read out of an instantiation on a wrapper: a method result
 * (`list.at(0)`) or a field read (`pair.first`) typed as the wrapper struct
 * becomes `<access>.value`, in place, so the expression has the real type
 * (`int?`, `int[]`). A store through the same access (`pair.first = null`)
 * then writes the wrapper's field.
 */
export function unwrap_generic_access(node: AccessNode, status: CheckStatus): void {
	const access = node.access;
	const type = access.type;
	if (!type?.name || type.is_array || type.is_nullable_array) return;
	const inner = wrapped_type_arg(type.name);
	if (!inner) return;
	if (type.is_nullable) {
		unwrap_nullable_generic_access(node, type, status);
		return;
	}
	const read = new AccessNode(node.start, node.target, access);
	for (const key of Object.keys(node)) {
		if (key === "target" || key === "access") continue;
		(read as unknown as Record<string, unknown>)[key] = (
			node as unknown as Record<string, unknown>
		)[key];
	}
	// A call result is bound to a temp first: the backends read a nullable
	// field's value and its `_has` flag as two loads of the target, which
	// would run the call twice (`ch.receive()` would take two messages).
	let target: BaseNode = read;
	if (access.node_type === "access_func") {
		const decl = new DeclarationNode(
			node.start,
			"private",
			"const",
			`_unwrap_${status.var_name_counter.value++}`,
			clone_type(type),
			read,
		);
		status.allocations.push(decl);
		const temp = new ValueNode(node.start, decl.name, clone_type(type));
		// Borrow tracking follows the unwrap back to the call, so an element
		// borrow (`const a = list.at(0)`) still roots at `list`.
		temp.unwrap_source = read;
		target = temp;
	}
	node.target = target;
	const field = new AccessFieldNode(access.start, "value", clone_type(inner));
	field.generic_unwrap = true;
	node.access = field;
}

/**
 * A nullable wrapper read (`T?` of a wrapped `T`: `list.at_or_null(0)` on a
 * `List<int?>`) unwraps through a null chain, `<access>?.value`, so null
 * stays null and a present wrapper yields its `value` — `int??` reads as
 * `int?`. A call result is bound to a temp first (single evaluation); the
 * node becomes the chain in place, so parents holding it see the chain.
 */
function unwrap_nullable_generic_access(node: AccessNode, type: Type, status: CheckStatus): void {
	const access = node.access;
	const read = new AccessNode(node.start, node.target, access);
	for (const key of Object.keys(node)) {
		if (key === "target" || key === "access") continue;
		(read as unknown as Record<string, unknown>)[key] = (
			node as unknown as Record<string, unknown>
		)[key];
	}
	let base: BaseNode = read;
	if (access.node_type === "access_func") {
		const decl = new DeclarationNode(
			node.start,
			"private",
			"const",
			`_unwrap_${status.var_name_counter.value++}`,
			clone_type(type),
			read,
		);
		status.allocations.push(decl);
		base = new ValueNode(node.start, decl.name, clone_type(type));
	}
	const field = new AccessFieldNode(access.start, "value");
	field.generic_unwrap = true;
	const chain = new NullAccessNode(node.start, base, field);
	for (const key of Object.keys(node)) delete (node as unknown as Record<string, unknown>)[key];
	Object.assign(node, chain);
	Object.setPrototypeOf(node, Object.getPrototypeOf(chain));
	const old_allow_null = status.allow_null_value;
	status.allow_null_value = true;
	check_node(node, status);
	status.allow_null_value = old_allow_null;
}

/**
 * Unwrap a free generic function's `T` result (`pick(x, y)` with `T` bound
 * to `int?`): the call is bound to a temp and the node becomes
 * `<temp>.value` (or `<temp>?.value` for a `T?` result) in place. A
 * wrapper's own constructor call is the wrapping, never unwrapped.
 */
export function unwrap_generic_call(node: FunctionCallNode, status: CheckStatus): void {
	const type = node.type;
	if (!type?.name || type.is_array || type.is_nullable_array) return;
	const inner = wrapped_type_arg(type.name);
	if (!inner || node.name === type.name) return;
	const call = Object.assign(Object.create(Object.getPrototypeOf(node)), node) as FunctionCallNode;
	// (Not enumerable, so not copied.)
	if (node.resolved_function) set_resolved_function(call, node.resolved_function);
	const decl = new DeclarationNode(
		node.start,
		"private",
		"const",
		`_unwrap_${status.var_name_counter.value++}`,
		clone_type(type),
		call,
	);
	status.allocations.push(decl);
	const temp = new ValueNode(node.start, decl.name, clone_type(type));
	const field = new AccessFieldNode(
		node.start,
		"value",
		type.is_nullable ? undefined : clone_type(inner),
	);
	field.generic_unwrap = true;
	const read = type.is_nullable
		? new NullAccessNode(node.start, temp, field)
		: new AccessNode(node.start, temp, field);
	for (const key of Object.keys(node)) delete (node as unknown as Record<string, unknown>)[key];
	Object.assign(node, read);
	Object.setPrototypeOf(node, Object.getPrototypeOf(read));
	if (type.is_nullable) {
		const old_allow_null = status.allow_null_value;
		status.allow_null_value = true;
		check_node(node, status);
		status.allow_null_value = old_allow_null;
	}
}

/**
 * Match-arm bindings of wrapped payloads (`case .some(v)` on an
 * `Option<int?>`): the binding is renamed to a hidden `_wrapped_N` (the
 * payload slot, still the wrapper) and the arm opens with
 * `const v = _wrapped_N.value`, so the arm reads the real type.
 */
export function unwrap_case_bindings(
	names: string[],
	params: ParameterNode[],
	branch: { statements: BaseNode[]; start: number },
	status: CheckStatus,
	owner?: string,
): void {
	for (let i = 0; i < names.length; i++) {
		const type = params[i]?.type;
		if (!type?.name || type.is_array || type.is_nullable || type.is_nullable_array) continue;
		const inner = wrapped_type_arg(type.name);
		if (!inner || names[i] === "_") continue;
		const name = names[i];
		const hidden = `_wrapped_${status.var_name_counter.value++}`;
		names[i] = hidden;
		const value = status.values.findLast((v) => v.name === name);
		if (value) value.name = hidden;
		const field = new AccessFieldNode(branch.start, "value", clone_type(inner));
		field.generic_unwrap = true;
		const read = new AccessNode(
			branch.start,
			new ValueNode(branch.start, hidden, clone_type(type)),
			field,
		);
		const binding = new DeclarationNode(branch.start, "private", "const", name, undefined, read);
		binding.case_binding_of = owner;
		branch.statements.unshift(binding);
	}
}

/**
 * Declare the wrapper beside its inner struct (`_Wrap_P_opt` right after
 * `struct P`), so it shares P's scope — a script's structs live in its
 * implicit `main`, where the JS backend nests them and the wrapper's derived
 * `hash`/`eq` must reach `P_hash`/`P_eq`. A scalar/string wrapper (or one
 * whose inner struct is not found) is a root declaration.
 */
function place_wrapper(
	root: RootNode,
	wrapper: StructNode,
	inner: Type,
	status: CheckStatus,
): void {
	// A bitset or enum element is declared the same way: the wrapper's C
	// typedef must follow the element's.
	const target: BaseNode | undefined =
		structs_named(status.structs, inner.name).find((s) => !s.is_library) ??
		(status.bitsets.find((b) => b.name === inner.name && !b.is_library) as BaseNode | undefined) ??
		(status.enums.find((e) => e.name === inner.name && !e.is_library) as BaseNode | undefined);
	const visit = (list: BaseNode[]): boolean => {
		const i = target ? list.indexOf(target) : -1;
		if (i >= 0) {
			list.splice(i + 1, 0, wrapper);
			return true;
		}
		for (const node of list) {
			const body = (node as { statements?: BaseNode[] }).statements;
			if (node.node_type === "func" && Array.isArray(body) && visit(body)) return true;
		}
		return false;
	};
	if (!target || !visit(root.statements)) root.statements.push(wrapper);
}
