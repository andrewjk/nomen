import { struct_needs_destroy } from "../build_common/destroy_analysis.ts";
import { has_string_fields } from "../build_common/has_string_fields.ts";
import {
	c_field_path_spelling,
	in_place_field_path_owners,
	in_place_field_path_root_struct_name,
	in_place_push_facts,
	in_place_receiver_path,
	type InPlacePushFacts,
} from "../build_common/in_place_push.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { move_enum_payload_arg } from "../build_common/moved_enum.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import {
	is_nullable_enum_with_data,
	is_nullable_struct_type,
} from "../build_common/nullable_struct.ts";
import { record_partial_move } from "../build_common/partial_moves.ts";
import {
	drop_self_written_string_field_records,
	scan_self_string_field_writes,
} from "../build_common/scan_self_string_writes.ts";
import { is_string_borrow } from "../build_common/string_return_analysis.ts";
import { param_is_string_transfer } from "../build_common/string_transfer.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { trait_slot } from "../build_common/trait_slots.ts";
import { transfer_ref_param_field_records } from "../build_common/transfer_ref_param_records.ts";
import { is_view_value } from "../build_common/view_value.ts";
import { is_built_in_type, is_scalar_type } from "../built_in_types.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import BaseNode from "../nodes/BaseNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type GroupedNode from "../nodes/GroupedNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { string_transfer_donor_owns_heap } from "./build_assignment_node.ts";
import { emit_row_free, emit_struct_destroys } from "./build_auto_free.ts";
import { ensure_enum_case_take_c } from "./build_enum_node.ts";
import {
	build_func_value_arg,
	build_func_value_call,
	emit_nullable_arg_flag,
	emit_variadic_pack_c,
	release_moved_args,
	takes_has_flag,
} from "./build_function_call_node.ts";
import build_node from "./build_node.ts";
import build_nursery_spawn from "./build_nursery_spawn.ts";
import { is_owned_heap_temp } from "./build_operation_node.ts";
import build_parameter_node from "./build_parameter_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import array_arg_wraps from "./utils/array_arg_wrap.ts";
import array_elem_c_type from "./utils/array_elem_c_type.ts";
import c_function_name from "./utils/c_function_name.ts";
import {
	find_decl_in_c_scopes,
	mark_struct_moved,
	release_payload_donor,
	splice_decl_from_c_scopes,
} from "./utils/c_scope.ts";
import c_type from "./utils/c_type.ts";
import {
	closure_dispose_arm,
	c_return_type,
	materialize_func_value,
	lambda_arg_decl,
	next_lambda_arg_temp,
	next_lambda_ret_temp,
} from "./utils/closure.ts";
import { begin_code_scratch, end_code_scratch } from "./utils/code_scratch.ts";
import is_decaying_array_arg, { heap_array_ref_arg } from "./utils/decaying_array_arg.ts";
import deep_array_copy_c from "./utils/deep_array_copy.ts";
import panic_code from "./utils/panic_code.ts";
import { with_ref_nullable_args } from "./utils/ref_nullable_args.ts";
import { with_ref_string_args } from "./utils/ref_string_args.ts";
import { emit_boxed_value_struct_c, try_emit_boxed_trait_arg_c } from "./utils/trait_box.ts";
import { trait_array_field_lvalue, trait_field_c_type } from "./utils/trait_field_lvalue.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import { c_view_key_arg, c_view_string_arg } from "./utils/view_value.ts";

/**
 * The C type of a single element of a `view T` slice, used to cast the
 * universal `nomen_view.ptr` for `.at`/`.set`. `view string`'s element is a
 * `char`; every other view's element is its own type name.
 */
function view_element_c_type(view_type: Type, status: BuildStatus): string {
	// A view of a nested array's rows: each slot is a row buffer pointer.
	if (view_type.elem) return `struct Array_${view_type.name} *`;
	const elem_name =
		view_type.name === "string" && !view_type.view_of_elements ? "char" : view_type.name;
	const is_struct = !!structs_named(status.structs, elem_name).find((s) => !s.is_simple_type);
	if (is_struct) return `struct ${elem_name}`;
	return c_type(elem_name);
}

/**
 * A call through a func-typed struct FIELD (`s.f(args)`): the field is a
 * `void *` slot holding a closure descriptor (CLOSURE.md) —
 * load { code, env } and call with the env first:
 * `((<ret> (*)(void *, <params>))((struct nomen_closure *)<field>)->code)
 *    (((struct nomen_closure *)<field>)->env, <args>)`.
 */
function build_func_field_call(
	node: AccessNode,
	access_func: AccessFunctionCallNode,
	status: BuildStatus,
): void {
	const target_type = type_from_value_node(node.target);
	const struct = structs_named(status.structs, target_type.name).at(0);
	const field = struct?.fields.find((f) => f.name === access_func.name);
	if (!field || !field.func_params) {
		// The checker only marks real func fields; fall back to a plain
		// field read so we never emit nothing.
		build_node(node.target, status);
		return;
	}
	const ret = c_return_type(field.func_return_type, status);
	// An INLINE capturing lambda argument to the func-typed parameter is a
	// one-shot heap descriptor the callee only borrows (CLOSURE.md) —
	// capture each into a wrapper-declared temp at its argument position
	// and reclaim once the call returns. (The func_field_call arg loop is
	// a plain value build — no type-based routing to interference.)
	const lambda_arg_temps = new Map<number, string>();
	for (let i = 0; i < access_func.params.length; i++) {
		const p = access_func.params[i];
		if (p.node_type !== "func") continue;
		if (!(p as FunctionNode).captures?.length) continue;
		const fp = field.func_params[i];
		if (!fp || !(fp.func_params || fp.func_return_type)) continue;
		lambda_arg_temps.set(i, next_lambda_arg_temp(p as FunctionNode));
	}
	if (lambda_arg_temps.size > 0) {
		status.code += `({ `;
		for (const tmp of lambda_arg_temps.values()) {
			status.code += lambda_arg_decl(tmp, status);
		}
	}
	const lambda_ret_tmp =
		lambda_arg_temps.size > 0 && ret !== "void" ? next_lambda_ret_temp() : undefined;
	if (lambda_ret_tmp) {
		status.code += `${ret} ${lambda_ret_tmp} = `;
	}
	// The field access `receiver.field` — reuse the ordinary access path so
	// `.`/`->` and ref receivers are handled uniformly. Built twice (code
	// and env reads); both loads of the same descriptor slot.
	const field_access = new AccessNode(
		node.start,
		node.target,
		new AccessFieldNode(node.start, access_func.name, field.type),
	);
	const capture = (fn: () => void): string => {
		const saved = status.code;
		status.code = "";
		fn();
		const out = status.code;
		status.code = saved;
		return out;
	};
	const desc_code = capture(() => {
		status.code += `((struct nomen_closure *)`;
		build_node(field_access, status);
		status.code += `)->code`;
	});
	const desc_env = capture(() => {
		status.code += `((struct nomen_closure *)`;
		build_node(field_access, status);
		status.code += `)->env`;
	});
	const signature = field.func_params;
	build_func_value_call(field.func_return_type, status, (flag) => {
		status.code += `((${ret} (*)(void *`;
		for (let i = 0; i < signature.length; i++) {
			status.code += ", ";
			build_parameter_node(signature[i], status);
			if (takes_has_flag(signature[i], status)) status.code += ", unsigned char";
		}
		if (flag) status.code += `, unsigned char *`;
		status.code += `))${desc_code})(${desc_env}`;
		for (let i = 0; i < access_func.params.length; i++) {
			status.code += ", ";
			const lambda_tmp = lambda_arg_temps.get(i);
			if (lambda_tmp) status.code += `(${lambda_tmp} = `;
			build_func_value_arg(
				access_func.params[i],
				signature[i],
				!!access_func.ref_param_indices?.includes(i),
				status,
			);
			if (lambda_tmp) status.code += `)`;
		}
		if (flag) status.code += `, &${flag}`;
		status.code += `)`;
	});
	if (lambda_arg_temps.size > 0) {
		for (const tmp of lambda_arg_temps.values()) {
			status.code += `; ${closure_dispose_arm(tmp)}`;
		}
		if (lambda_ret_tmp) status.code += `; ${lambda_ret_tmp}`;
		status.code += `; })`;
	}
	release_moved_args(access_func, status);
}

/**
 * Compute a C expression that yields a `struct Nursery *` for the receiver of
 * a `name.spawn(...)` escape-hatch call. A `ref Nursery` parameter is already a
 * pointer; any other Nursery lvalue (the async block's named local, etc.)
 * needs its address taken.
 */
function nursery_pointer_expr(target: BaseNode, status: BuildStatus): string {
	if (target.node_type === "value") {
		const name = (target as ValueNode).value;
		// ref Nursery param — emitted as `struct Nursery *name`.
		if (status.function_ref_params?.has(name)) return name;
	}
	// Any other Nursery lvalue: build it and take its address.
	const saved = begin_code_scratch(status);
	status.suppress_dereference = true;
	build_node(target, status);
	status.suppress_dereference = false;
	const expr = end_code_scratch(status, saved);
	return "&" + expr;
}

/**
 * Build a node for use as a vtable dispatch target. The vtable lives at offset
 * 0 of the struct (`_vt`), so `_get_trait_func` needs a POINTER to the struct
 * (not the by-value struct). When the target is the implicit `self` parameter,
 * it is already that pointer, so emit it directly (a value use would
 * dereference it). A ref/trait/class param is already a pointer; any
 * other lvalue (local variable) gets its address taken. `&*x` is valid C and
 * simplifies to `x`, so a ref param that slipped through still lands on its
 * pointer.
 */
export function build_vtable_target(node: BaseNode, status: BuildStatus) {
	if (node.node_type === "value") {
		const name = (node as ValueNode).value;
		if (name === "self") {
			status.code += "self";
			return;
		}
		// A `ref` trait param points at the caller's boxed-handle slot
		// (`void **`): the receiver is the HANDLE — deref once.
		if (name !== "self" && status.ref_trait_params?.has(name)) {
			status.code += `(*${c_function_name(name)})`;
			return;
		}
		// A CAPTURED trait/class receiver lives in the closure env as a
		// pointer (`_env->name`); emit it directly — taking its address would
		// pass the env slot, not the instance (CLOSURE.md Phase 2c).
		const captured_shadowed =
			!!status.current_function?.params.some((p) => p.name === name) ||
			!!find_decl_in_c_scopes(status, name);
		if (!captured_shadowed && status.closure_env?.has(name)) {
			status.code += status.closure_env.get(name)!;
			return;
		}
		// ref/trait/class param — emitted as `struct T *name`, already a
		// pointer. A root-scope trait global is the same pointer storage
		// (`void *name`), registered in the body-global map because
		// class_vars is reset at each function body.
		if (
			status.function_ref_params?.has(name) ||
			status.class_vars?.has(name) ||
			status.trait_class_globals?.has(name)
		) {
			status.code += c_function_name(name);
			return;
		}
	}
	// A class-typed RECEIVER EXPRESSION (a container element access like
	// `rules.at(i)`, or any expression whose static type is a class) already
	// evaluates to the instance pointer — vtable dispatch wants that pointer,
	// not its address. `&expr` would be `&` of an rvalue (clang: "cannot take
	// the address of an rvalue"). Bare locals are handled above; an inline
	// value-struct-backed trait slot still takes its address below.
	if (node.node_type !== "value") {
		const expr_type = type_from_value_node(node);
		const expr_is_class =
			!!expr_type?.name && !!structs_named(status.structs, expr_type.name).find((s) => s.is_class);
		// A trait-typed FIELD (`h.pet`) holds the boxed handle itself (B5):
		// the field's value is already the instance pointer.
		const expr_is_trait_field =
			is_field_chain(node) &&
			!!expr_type?.name &&
			!expr_type.is_ref &&
			status.traits.some((t) => t.name === expr_type.name);
		if (expr_is_class || expr_is_trait_field) {
			status.suppress_dereference = true;
			build_node(node, status);
			status.suppress_dereference = false;
			return;
		}
	}
	// Any other lvalue: build it without the ref-param deref and take its address.
	const saved = begin_code_scratch(status);
	status.suppress_dereference = true;
	build_node(node, status);
	status.suppress_dereference = false;
	const expr = end_code_scratch(status, saved);
	status.code += "&" + expr;
}

/** A chain of field accesses rooted at a variable (`h.xs`, `a.b.xs`). */
function is_field_chain(node: BaseNode): boolean {
	if (node.node_type !== "access") return false;
	const access = node as AccessNode;
	if (access.access.node_type !== "access_field") return false;
	return access.target.node_type === "value" || is_field_chain(access.target);
}

/**
 * A method receiver that is a plain C array (see array_receiver_wrap), as its
 * C name and element count.
 */
function plain_array_receiver(
	node: AccessNode,
	target_type: Type,
	status: BuildStatus,
): { recv: string; length: string } | undefined {
	if (!target_type.is_array) return undefined;
	// An inline fixed-size array FIELD (`h.xs`, `struct Holder { var
	// int[3] xs }`) is a plain C array member: wrap it like a stack local,
	// from its literal compile-time length.
	if (is_field_chain(node.target)) {
		if (target_type.is_array_heap || target_type.length?.node_type !== "value") return undefined;
		// The DECLARED field must be fixed-size (the struct layout's rule: a
		// written length has a source position). An unsized `T[]` field holds
		// a pointer; its type may only carry a length stamped from a call.
		const field_access = node.target as AccessNode;
		const owner = type_from_value_node(field_access.target);
		const field_name = (field_access.access as AccessFieldNode).name;
		const field = structs_named(status.structs, owner?.name)
			.at(0)
			?.fields.find((f) => f.name === field_name);
		if (field?.type.length?.node_type !== "value" || (field.type.length.start ?? -1) < 0) {
			return undefined;
		}
	} else if (node.target.node_type !== "value") {
		return undefined;
	}
	const target_value = node.target.node_type === "value" ? (node.target as ValueNode).value : "";
	if (target_type.is_array_heap || status.heap_array_vars?.has(target_value)) return undefined;
	// Element-count expression: the auto_free registration for mv
	// stack arrays, the checker's stamped compile-time length, or a
	// variadic param's hidden `_<name>_len`. Without one there is no sound
	// wrap (e.g. a `T[]` param's runtime length), so leave the receiver
	// untouched.
	let length: string | undefined;
	if (status.stack_array_lengths?.has(target_value)) {
		length = status.stack_array_lengths.get(target_value);
	} else if (target_type.length) {
		const saved = begin_code_scratch(status);
		build_node(target_type.length, status);
		length = end_code_scratch(status, saved);
	} else if (status.function_variadic_params?.has(target_value)) {
		length = `_${target_value}_len`;
	}
	if (!length) return undefined;
	// Capture the receiver's C lvalue text (the bare array identifier).
	const saved = begin_code_scratch(status);
	status.suppress_dereference = true;
	build_node(node.target, status);
	status.suppress_dereference = false;
	const recv = end_code_scratch(status, saved);
	return { recv, length };
}

/**
 * `xs.at_or_panic(i)` / `xs.at_or(i, fallback)` on a plain C array of scalars:
 * test the index in place. Calling the library's method copies the whole array
 * into a header temp first (array_receiver_wrap), once per element read.
 */
function build_plain_array_checked_read(
	node: AccessNode,
	call: AccessFunctionCallNode,
	target_type: Type,
	status: BuildStatus,
): boolean {
	const params = call.name === "at_or_panic" ? 1 : call.name === "at_or" ? 2 : 0;
	if (!params || call.params.length !== params) return false;
	if (target_type.elem || !is_scalar_type(target_type.name)) return false;
	const plain = plain_array_receiver(node, target_type, status);
	if (!plain) return false;
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const index = `_ati_${id}`;
	status.code += `({ long long ${index} = `;
	build_node(call.params[0], status);
	const in_range = `(${index} >= 0L) && (${index} < ${plain.length})`;
	if (params === 2) {
		const elem_c = c_type(target_type.name);
		status.code += `; ${elem_c} _atf_${id} = `;
		build_node(call.params[1], status);
		status.code += `; (${in_range}) ? ${plain.recv}[${index}] : _atf_${id}; })`;
		return true;
	}
	status.code += `; if (!(${in_range})) { ${panic_code("index out of range", node.start, status)}} `;
	status.code += `${plain.recv}[${index}]; })`;
	return true;
}

/**
 * An Array method's `self` is a `struct Array_<T>*` — header `[0]=_vt`,
 * `[8]=length`, elements at `+16` — which is exactly what a heap receiver
 * (`struct Array_<T>*`) already is. A NON-heap receiver (a plain stack C
 * array `T w[N]`, or a variadic `...T` param lowered to `T *w`) would pass
 * the bare element pointer, so the callee's `self->length` and the raw
 * bodies' `(T*)((char*)self + sizeof(*self))` reads land on garbage
 * (`w[1]`, `w + 2`). When such a receiver with a usable length calls a
 * method on the mono `Array_<T>` struct, build a statement-expression
 * temporary carrying a proper header plus a copy of the elements — the
 * same wrap the binary-operator operand path uses
 * (build_array_operand_for_call). A `ref self` callee additionally gets
 * its element copy written back after the call, so mutations through
 * `self` reach the caller's array.
 */
function array_receiver_wrap(
	node: AccessNode,
	target_type: Type | undefined,
	target_method: FunctionNode | undefined,
	mono_struct_name: string,
	status: BuildStatus,
): { prefix: string; self_expr: string; suffix: string } | undefined {
	if (!target_type || !mono_struct_name.startsWith("Array_")) return undefined;
	const plain = plain_array_receiver(node, target_type, status);
	if (!plain) return undefined;
	const { recv, length } = plain;

	const elem_c = c_type(mono_type_name(target_type));
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const wrap = `_arrm_${id}`;
	const method_self_is_ref = !!target_method?.params?.some(
		(p) => p.is_self_param && (p.is_ref || p.type?.is_ref),
	);
	const ret = target_method?.return_type;
	const ret_c = !ret?.name ? "void" : ret.is_array ? "void*" : c_type(ret.name);
	const bytes = `${length} * sizeof(${elem_c})`;
	// A compile-time length sizes the wrap struct's inline `_d[N]` member
	// directly. A runtime length (a variadic receiver's `_<name>_len`) can't
	// — VLAs are illegal in struct members — so use a flat VLA byte buffer
	// with the 16-byte header at its start and the elements memcpy'd to +16
	// (exactly where `sizeof(struct Array_<T>)`-based reads expect them).
	const length_is_literal = /^(\d+L?|0x[0-9a-fA-F]+)$/.test(length.trim());
	let prefix: string;
	let self_expr: string;
	if (length_is_literal) {
		prefix =
			`({ struct { struct ${mono_struct_name} _h; ${elem_c} _d[${length}]; } ${wrap}; ` +
			`${wrap}._h._vt = 0; ${wrap}._h.length = ${length}; ` +
			`memcpy(${wrap}._d, ${recv}, ${bytes}); ` +
			(method_self_is_ref && ret_c !== "void" ? `${ret_c} _arrm_r_${id} = ` : "");
		self_expr = `(struct ${mono_struct_name}*)&${wrap}`;
	} else {
		prefix =
			`({ char ${wrap}[sizeof(struct ${mono_struct_name}) + ${bytes}]; ` +
			`struct ${mono_struct_name}* _arrm_p_${id} = (struct ${mono_struct_name}*)${wrap}; ` +
			`_arrm_p_${id}->_vt = 0; _arrm_p_${id}->length = ${length}; ` +
			`memcpy(${wrap} + sizeof(struct ${mono_struct_name}), ${recv}, ${bytes}); ` +
			(method_self_is_ref && ret_c !== "void" ? `${ret_c} _arrm_r_${id} = ` : "");
		self_expr = `_arrm_p_${id}`;
	}
	const copy_back = `memcpy(${recv}, ${
		length_is_literal ? `${wrap}._d` : `${wrap} + sizeof(struct ${mono_struct_name})`
	}, ${bytes}); `;
	const suffix =
		(method_self_is_ref
			? `; ${copy_back}` + (ret_c !== "void" ? `_arrm_r_${id}; ` : `(void)0; `)
			: "") + `; })`;
	return { prefix, self_expr, suffix };
}

/**
 * The in-place receiver spelled as a C lvalue: a bare local's name, or —
 * the field-path tranche — the root plus one separator per hop. The root
 * is a pointer when it is a `ref` param (methods receive
 * `struct T* self`; a custom `#init`'s by-value self is not a ref param
 * and spells dots); a hop is `->` when its field type is a class instance
 * (the field slot holds the instance pointer), `.` for inline value-struct
 * storage.
 */
/** The string `name` now belongs to someone else: its scope-exit free is
 *  skipped, through its runtime flag where it has one. */
function mark_string_donor_moved(status: BuildStatus, name: string): void {
	const src_flag = status.c_mv_owns_flags?.get(name);
	if (src_flag !== undefined) {
		if (!status.pending_mv_owns_sets) status.pending_mv_owns_sets = [];
		status.pending_mv_owns_sets.push(`${src_flag} = 1;`);
	} else {
		if (!status.moved_string_vars) status.moved_string_vars = new Set();
		status.moved_string_vars.add(name);
	}
}

function c_in_place_receiver(facts: InPlacePushFacts, status: BuildStatus): string {
	const fields = facts.receiver_field_path;
	const root = c_function_name(facts.receiver);
	if (!fields?.length) return root;
	return c_field_path_spelling(
		root,
		fields,
		facts.receiver_class_hops ?? [],
		status.function_ref_params?.has(facts.receiver) ?? false,
	);
}

/** The root hop's owner for a field-path receiver (undefined for a bare
 *  value target — the bare-local path uses the value type instead). */
function field_path_root_struct(status: BuildStatus, target: BaseNode): string | undefined {
	const path = in_place_receiver_path(target);
	if (!path?.fields.length) return undefined;
	return in_place_field_path_root_struct_name(status, path.root);
}

export default function build_access_node(node: AccessNode, status: BuildStatus) {
	// `mv root.field` (a partial move): the root's teardown skips the field.
	if (node.partial_move) note_partial_move_c(node, status);
	if (node.access.node_type !== "access_func") {
		build_access(node, status);
		return;
	}
	const access = node.access as AccessFunctionCallNode;
	const return_type = access.is_func_field_call
		? access.resolved_function?.return_type
		: access.type;
	with_ref_nullable_args(access.params, access.ref_nullable_args, return_type, status, () =>
		with_ref_string_args(access.params, access.ref_param_indices, return_type, status, () =>
			build_access(node, status),
		),
	);
}

function build_access(node: AccessNode, status: BuildStatus) {
	// D3 string-transfer bookkeeping: the resolved method (or trait default)
	// is scoped to the access_func case, but the post-call move_param walk
	// below needs the callee's param conventions — record it here.
	let string_transfer_callee: FunctionNode | undefined;
	// PERF:
	let target_type = type_from_value_node(node.target);
	if (!target_type?.name && node.target.node_type === "value") {
		const name = (node.target as ValueNode).value;
		if (name === "self" && status.current_struct) {
			target_type = new Type(status.current_struct.name);
		} else if (status.variable_types?.has(name)) {
			target_type = status.variable_types.get(name)!;
		} else {
			const decl = status.scoped_declarations.findLast((d) => d.name === name);
			if (decl?.type?.name) {
				target_type = decl.type;
			}
		}
	}
	// Method-call result receiver (e.g. `self.keys.load_T(k).hash()` in a
	// monomorphized generic body): the AccessFunctionCallNode's cached `.type`
	// may carry a stale generic type param ("T") or be empty. Resolve the
	// actual return type by walking the access chain through the structs.
	if (
		node.target.node_type === "access" &&
		(!target_type?.name || !structs_named(status.structs, target_type.name).at(0))
	) {
		const resolved = resolve_access_type(node.target as AccessNode, status);
		if (resolved?.name) target_type = resolved;
	}
	// A bare variable's ValueNode.type may not carry `is_view` (the checker
	// stores the full declared type on the declaration, not always on each
	// use-site ValueNode). Recover it from variable_types so view access ops
	// (`.length`, `.at`, `.to_string`) are recognized.
	if (
		!target_type.is_view &&
		node.target.node_type === "value" &&
		status.variable_types?.has((node.target as ValueNode).value)
	) {
		const vt = status.variable_types.get((node.target as ValueNode).value)!;
		if (vt.is_view) target_type = vt;
	}
	const trait = status.traits.find((t) => t.name === target_type.name);
	const enum_node = status.enums.find((e) => e.name === target_type.name);
	const bitset_node = status.bitsets.find((b) => b.name === target_type.name);

	switch (node.access.node_type) {
		case "access_field": {
			const access_field = node.access as AccessFieldNode;
			// Variadic param .length → hidden _name_len parameter
			if (
				target_type.is_array &&
				access_field.name === "length" &&
				node.target.node_type === "value" &&
				status.function_variadic_params?.has((node.target as ValueNode).value)
			) {
				status.code += `_${(node.target as ValueNode).value}_len`;
				return;
			}
			// Heap array .length → pointer field access (result->length)
			if (
				target_type.is_array &&
				access_field.name === "length" &&
				node.target.node_type === "value" &&
				status.heap_array_vars?.has((node.target as ValueNode).value)
			) {
				build_node(node.target, status);
				status.code += `->length`;
				return;
			}
			// Heap `Array<T>` field / expression .length → the value is a
			// `struct Array_<T>*` pointer, so `.length` is `->length`.
			if (target_type.is_array && target_type.is_array_heap && access_field.name === "length") {
				build_node(node.target, status);
				status.code += `->length`;
				return;
			}
			// HACK:
			if (target_type.is_array && access_field.name === "length") {
				// A fixed-array PARAMETER decays to a pointer in the C
				// signature, so `sizeof(x) / sizeof(elem)` yields
				// pointer-size / elem-size (0 for fat strings). When the
				// checker stamped a compile-time length on the param's type
				// (from the call site's array literal), emit it directly.
				const target_is_param =
					node.target.node_type === "value" &&
					!!status.current_function?.params.some(
						(p) => !p.is_self_param && p.name === (node.target as ValueNode).value,
					);
				if (target_is_param && target_type.length) {
					build_node(target_type.length, status);
					return;
				}
				// No stamp: an uncalled function (see build_for_loop_node).
				// `sizeof` of the decayed pointer would be meaningless.
				// With no stamp, every caller passes a heap array (its data
				// pointer, the header just before it).
				if (target_is_param && !target_type.is_array_heap) {
					const header = `struct Array_${target_type.name}`;
					if (status.structs.some((s) => s.name === `Array_${target_type.name}`)) {
						status.code += `((${header}*)((char*)(`;
						build_node(node.target, status);
						status.code += `) - sizeof(${header})))->length`;
					} else {
						status.code += `0L`;
					}
					return;
				}
				// A binding that took the array by `mv` is a pointer in C
				// (`long *m = a`), so `sizeof` would measure the pointer:
				// use the compile-time length the checker carried over.
				if (
					node.target.node_type === "value" &&
					target_type.length?.node_type === "value" &&
					/^\d+$/.test((target_type.length as ValueNode).value)
				) {
					build_node(target_type.length, status);
					return;
				}
				// Cast to Nomen's `int` (long): the bare quotient is size_t,
				// and `i < xs.length` would be a signed/unsigned compare.
				const type = c_type(target_type.name);
				status.code += "((long long)(sizeof(";
				build_node(node.target, status);
				status.code += `) / sizeof(${type})))`;
				return;
			}
			// view T.length — the slice's stored length (a real field on the
			// universal nomen_view struct, no strlen). Must precede the
			// string.length case: a view string also has name "string".
			if (target_type.is_view && access_field.name === "length") {
				build_node(node.target, status);
				status.code += `.len`;
				return;
			}
			// string.length — computed property that the check pass types as int
			// (see check_access_node). There's no `length` field on the C `char*`,
			// so lower it to `strlen`.
			if (target_type.name === "string" && access_field.name === "length") {
				emit_string_length(node.target, status);
				return;
			}
			if (enum_node) {
				const enum_case = enum_node.cases.find((c) => c.name === access_field.name);
				if (enum_case) {
					if (enum_node.has_associated_data) {
						status.code += `${enum_node.name}_${enum_case.name}_init()`;
					} else {
						status.code += `${enum_node.name}_${enum_case.name}`;
					}
					return;
				}
			}
			// Enum payload field access (e.g. `insect.alive` where `alive` is
			// a field of the `still_alive` case): lower to the union path
			// `target._data._case_name.field_name`.
			if (enum_node?.has_associated_data) {
				for (const c of enum_node.cases) {
					const param = c.params?.find((p) => p.name === access_field.name);
					if (param) {
						const target_value =
							node.target.node_type === "value" ? (node.target as ValueNode).value : "";
						const target_is_ref = !!status.function_ref_params?.has(target_value);
						if (target_is_ref) status.suppress_dereference = true;
						build_node(node.target, status);
						status.suppress_dereference = false;
						status.code += target_is_ref
							? `->_data._${c.name}.${access_field.name}`
							: `._data._${c.name}.${access_field.name}`;
						return;
					}
				}
			}
			if (bitset_node) {
				if (bitset_node.cases.includes(access_field.name)) {
					status.code += `${bitset_node.name}_${access_field.name}`;
					return;
				}
			}
			// Static function reference (e.g. `Console.write` used as a value,
			// not called). Emit the mangled C function name instead of the
			// dotted Nomen name. A struct field with the same name as a method
			// (e.g. Graph.edge_target) takes precedence — only treat this as a
			// function reference when there is no colliding field.
			if (target_type.name) {
				const target_struct = structs_named(status.structs, target_type.name).find(
					(s) =>
						s.functions?.some((f) => f.name === access_field.name) &&
						!s.fields?.some((f) => f.name === access_field.name),
				);
				if (target_struct) {
					// A static method reference as a VALUE materializes its
					// closure descriptor (CLOSURE.md) — the target
					// method's signature is unchanged; the descriptor's thunk
					// forwards (env, args...). The method's emission label is
					// the `Struct_method` convention (the same name the
					// non-value path emits below).
					const method = target_struct.functions.find((f) => f.name === access_field.name);
					if (method) {
						const conventional = `${target_type.name}_${access_field.name.replace(/#/g, "")}`;
						if (!method.label_name) method.label_name = conventional;
						status.code += materialize_func_value(method, status);
						return;
					}
					const fn_c_name = access_field.name.replace(/#/g, "");
					status.code += `${target_type.name}_${fn_c_name}`;
					return;
				}
			}
			if (trait) {
				// If the target is a trait, we need to call the get/set method
				const traitField = trait.fields.find((f) => f.name == access_field.name)!;
				const array_lvalue = trait_array_field_lvalue(node, status);
				if (array_lvalue) {
					status.code += array_lvalue;
					break;
				}
				const type = trait_field_c_type(traitField.type, status);
				const cast = `(${type}(*)(void *))`;
				status.code += `(${cast}_get_trait_func((void *)`;
				build_vtable_target(node.target, status);
				const trait_index = trait_slot(status, trait);
				const field_index = trait.functions.length + trait.fields.indexOf(traitField) * 2;
				status.code += `, ${trait_index}, ${field_index}))(`;
				build_vtable_target(node.target, status);
				status.code += `)`;
				break;
			} else {
				const target_value =
					node.target.node_type === "value" ? (node.target as ValueNode).value : "";
				// `self` is always emitted as a pointer in the generated C
				// (matching aarch64). It lives in function_ref_params whenever
				// it's a pointer param (regular/var/ref self) and is absent
				// only for a custom #init's local by-value `self`. So the
				// generic function_ref_params check is correct for self too,
				// without the old `self_is_ref` special-casing.
				// For chained access (e.g. `h2.content.value`), the target
				// (`h2.content`) may be a class pointer even though it's not a
				// bare variable — check target_type too.
				const target_type_is_class = !!structs_named(status.structs, target_type?.name).find(
					(s) => s.is_class,
				);
				const target_is_ref =
					!!status.function_ref_params?.has(target_value) ||
					!!status.class_vars?.has(target_value) ||
					target_type_is_class;
				// A `ref` class param is a double pointer (`struct T **`); a
				// field read needs `(*target)->field`.
				if (status.ref_class_params?.has(target_value)) {
					status.code += `(*${target_value})->${access_field.name}`;
					break;
				}
				if (target_is_ref) {
					// The target is a pointer param; `->` dereferences it, so
					// don't let build_value_node emit `*target`.
					status.suppress_dereference = true;
				}
				build_node(node.target, status);
				status.suppress_dereference = false;
				status.code += target_is_ref ? `->${access_field.name}` : `.${access_field.name}`;
			}
			break;
		}
		case "access_func": {
			const access_func = node.access as AccessFunctionCallNode;
			// A handler registration (docs/HANDLERS.md): the checker hoisted
			// the closure into a hidden method and checked the site into a
			// dispatch arm — the registration itself emits no code.
			if (access_func.is_handler_registration) {
				return;
			}
			// Thread.start / Thread.detach / Coroutine.start are ordinary
			// methods on the library classes (ASYNC.md).
			// Escape hatch: `nursery.start(Thread(fn(args)))` — the single
			// parameter is the Thread construction (or a Thread-typed
			// expression); launch its packed closure and register the future
			// with the receiver Nursery's runtime futures/count pointers.
			// See ASYNC.md.
			if (access_func.is_nursery_spawn) {
				const nursery_ptr = nursery_pointer_expr(node.target, status);
				build_nursery_spawn(access_func, nursery_ptr, status);
				return;
			}
			// `s.f(args)` where `f` is a func-typed FIELD: an indirect call
			// through the stored code pointer, cast to the field's signature.
			if (access_func.is_func_field_call) {
				build_func_field_call(node, access_func, status);
				return;
			}
			// `Array<Array<T>>.with(row, n)`: n slots, each a deep copy of
			// the row (a heap row buffer — see check_nested_with).
			if (access_func.nested_with && access_func.type?.elem) {
				const outer = access_func.type;
				const row = outer.elem!;
				const id = (status.label_counter = (status.label_counter ?? 0) + 1);
				const header = `sizeof(struct Array_${outer.name})`;
				const slot = array_elem_c_type(outer);
				const scratch = (n: BaseNode): string => {
					const saved = begin_code_scratch(status);
					build_node(n, status);
					return end_code_scratch(status, saved);
				};
				const v = `_nw_v_${id}`;
				const n = `_nw_n_${id}`;
				const o = `_nw_o_${id}`;
				const k = `_nw_k_${id}`;
				status.code +=
					`({ ${slot} ${v} = ${scratch(access_func.params[0])}; long long ${n} = ${scratch(access_func.params[1])}; ` +
					`struct Array_${outer.name}* ${o} = malloc(${header} + ${n} * sizeof(${slot})); ` +
					`${o}->_vt = 0; ${o}->length = ${n}; ` +
					`for (long long ${k} = 0; ${k} < ${n}; ${k}++) { ` +
					`((${slot}*)((char*)${o} + ${header}))[${k}] = ${deep_array_copy_c(status, row, v)}; } ` +
					`${o}; })`;
				return;
			}
			// `xs + ys` / `xs * n` on a NESTED array (rewrite_array_operator):
			// a fresh outer buffer, each slot a deep copy of a source row.
			if (access_func.nested_op && access_func.type?.elem) {
				const outer = access_func.type;
				const row = outer.elem!;
				const id = (status.label_counter = (status.label_counter ?? 0) + 1);
				const arr = `struct Array_${outer.name}`;
				const header = `sizeof(${arr})`;
				const slot = array_elem_c_type(outer);
				const scratch = (n: BaseNode): string => {
					const saved = begin_code_scratch(status);
					build_node(n, status);
					return end_code_scratch(status, saved);
				};
				const slots = (p: string): string => `((${slot}*)((char*)${p} + ${header}))`;
				const a = `_no_a_${id}`;
				const b = `_no_b_${id}`;
				const na = `_no_na_${id}`;
				const n = `_no_n_${id}`;
				const o = `_no_o_${id}`;
				const k = `_no_k_${id}`;
				const src = `_no_s_${id}`;
				let head: string;
				let pick: string;
				if (access_func.nested_op === "add") {
					head =
						`${arr}* ${b} = (${arr}*)(${scratch(access_func.params[0])}); ` +
						`long long ${n} = ${na} + ${b}->length; `;
					pick = `${k} < ${na} ? ${slots(a)}[${k}] : ${slots(b)}[${k} - ${na}]`;
				} else {
					head =
						`long long ${b} = ${scratch(access_func.params[0])}; ` +
						`long long ${n} = ${na} * (${b} < 0 ? 0 : ${b}); `;
					pick = `${slots(a)}[${k} % ${na}]`;
				}
				status.code +=
					`({ ${arr}* ${a} = (${arr}*)(${scratch(node.target)}); long long ${na} = ${a}->length; ${head}` +
					`${arr}* ${o} = malloc(${header} + ${n} * sizeof(${slot})); ` +
					`${o}->_vt = 0; ${o}->length = ${n}; ` +
					`for (long long ${k} = 0; ${k} < ${n}; ${k}++) { ${slot} ${src} = ${pick}; ` +
					`${slots(o)}[${k}] = ${deep_array_copy_c(status, row, src)}; } ` +
					`${o}; })`;
				return;
			}
			// `copy()` of a NESTED array: the library mono only sees the
			// innermost element, so copy every row level inline.
			if (access_func.deep_array_copy && access_func.type) {
				const saved = begin_code_scratch(status);
				build_node(node.target, status);
				const src = end_code_scratch(status, saved);
				status.code += deep_array_copy_c(status, access_func.type, src);
				return;
			}
			// `view T` builtins operate on the universal (ptr, len) slice directly:
			//   v.at(i)       →  ((Elem*)v.ptr)[i]
			//   v.slice(s, e) →  re-rooted sub-view (string views; no copy)
			//   v.to_string() →  malloc(len+1); memcpy; null-terminate (owned copy)
			//     (slice/to_string are string-only; at works for any view.)
			// Views are read-only — there is no `.set`.
			if (target_type.is_view) {
				if (access_func.name === "at" && access_func.params.length === 1) {
					const elem = view_element_c_type(target_type, status);
					status.code += `((${elem}*)`;
					status.suppress_dereference = true;
					build_node(node.target, status);
					status.suppress_dereference = false;
					status.code += `.ptr)[`;
					build_node(access_func.params[0], status);
					status.code += `]`;
					return;
				}
				if (
					access_func.name === "slice" &&
					target_type.name === "string" &&
					access_func.params.length === 2
				) {
					// view string slice → sub-view: re-root the (ptr, len)
					// pair without copying. Without this arm a view receiver
					// fell through to `string_slice(nomen_string, ...)` and
					// failed to compile (nomen_view vs nomen_string).
					const id = (status.label_counter = (status.label_counter ?? 0) + 1);
					const tmp = `_vsl_${id}`;
					status.code += `({ nomen_view ${tmp} = `;
					build_node(node.target, status);
					status.code += `; long long _s = `;
					build_node(access_func.params[0], status);
					status.code += `; nomen_view _r; _r.ptr = (void*)((char*)${tmp}.ptr + _s); _r.len = (long long)(`;
					build_node(access_func.params[1], status);
					status.code += ` - _s); _r; })`;
					return;
				}
				if (access_func.name === "to_string" && target_type.name === "string") {
					// view string → owned fat string: the len is already on the
					// view — copy exactly len bytes and NUL-terminate.
					const id = (status.label_counter = (status.label_counter ?? 0) + 1);
					const tmp = `_vts_${id}`;
					status.code += `({ nomen_view ${tmp} = `;
					build_node(node.target, status);
					status.code += `; char* _p = nomen_string_malloc(${tmp}.len + 1); memcpy(_p, ${tmp}.ptr, ${tmp}.len); _p[${tmp}.len] = 0; (nomen_string){ _p, ${tmp}.len }; })`;
					return;
				}
			}
			// Inline .at()/.set()/.first() on plain C arrays (target_type.is_array
			// with a known length means a stack/local C array, not an Array_*
			// struct). Variadic params are also plain C arrays (`T *name`),
			// so they hit this path too. Heap arrays (returned from functions)
			// must NOT inline — they use the Array_<T>_at/_first helpers.
			// Heap arrays — locals/params registered in heap_array_vars AND
			// `Array<T>`-typed fields (is_array_heap, whose field value is a
			// `struct Array_<T>*` pointer) — must NOT inline; they use the
			// Array_<T>_at/_set/_first helpers.
			const target_is_heap_array =
				target_type.is_array_heap ||
				(node.target.node_type === "value" &&
					!!status.heap_array_vars?.has((node.target as ValueNode).value));
			// An owning struct element of a heap array is read IN PLACE too
			// (`h.at(i).m.get(...)`, `h.at(i).copy()`): the read is a borrow of
			// the slot, and the helper's by-value return is not an lvalue the
			// chain can take the address of.
			const heap_owning_at =
				target_is_heap_array &&
				!target_type.elem &&
				access_func.name === "at" &&
				access_func.params.length === 1 &&
				// Inline mv structs only: a class (Box included) element is a pointer slot
				// the helper already hands back by value.
				(() => {
					const s = structs_named(status.structs, target_type.name).at(0);
					return !!s?.is_owning && !s.is_class && !s.is_simple_type;
				})();
			const wants_inline =
				target_type.is_array &&
				(access_func.inline_nested_access === true ||
					heap_owning_at ||
					(!target_is_heap_array &&
						((access_func.name === "at" && access_func.params.length === 1) ||
							(access_func.name === "set" && access_func.params.length === 2) ||
							(access_func.name === "first" && access_func.params.length === 0) ||
							(access_func.name === "slice" && access_func.params.length === 2))));
			if (build_plain_array_checked_read(node, access_func, target_type, status)) return;
			if (wants_inline) {
				// A NESTED receiver (`g.at(0)`, `g.at(0).at(1)`,
				// `g.at(0).set(1, v)`) — bare local, chained expression, param,
				// or field — holds/produces a heap outer-buffer POINTER whose
				// slots are row pointers: the data starts past the
				// `Array_<T>` length header.
				const chained_nested = access_func.inline_nested_access === true;
				const emit_chained_base = () => {
					// The slot type: a level with `elem` holds row POINTERS
					// (`struct Array_<T>*`), so the chained expression stays
					// pointer-typed (`.length`/`.at` on the result dereference
					// it); an innermost scalar level keeps the plain C type.
					const slot_c = target_type.elem
						? array_elem_c_type(target_type)
						: c_type(target_type.name);
					status.code += `((${slot_c}*)((char*)`;
					status.suppress_dereference = true;
					build_node(node.target, status);
					status.suppress_dereference = false;
					status.code += ` + sizeof(struct Array_${target_type.name})))`;
				};
				if (access_func.name === "at") {
					if (chained_nested || heap_owning_at) {
						emit_chained_base();
						status.code += `[`;
						build_node(access_func.params[0], status);
						status.code += `]`;
						break;
					}
					status.code += `(`;
					status.suppress_dereference = true;
					build_node(node.target, status);
					status.suppress_dereference = false;
					status.code += `[`;
					build_node(access_func.params[0], status);
					status.code += `])`;
					break;
				}
				if (access_func.name === "set" && target_type.elem) {
					// Replacing a ROW (`g.set(i, row)`): the outer buffer owns
					// its rows, so store a deep copy of the value (the checker
					// made it a heap row buffer) and free the displaced row.
					// The copy is taken first — the value may alias that row.
					const id = (status.label_counter = (status.label_counter ?? 0) + 1);
					const row_c = array_elem_c_type(target_type);
					const slot = `_nset_${id}`;
					const fresh = `_nset_v_${id}`;
					const old = `_nset_o_${id}`;
					const saved = begin_code_scratch(status);
					build_node(access_func.params[1], status);
					const value = end_code_scratch(status, saved);
					status.code += `({ ${row_c} ${fresh} = ${deep_array_copy_c(status, target_type.elem, value)}; `;
					status.code += `${row_c}* ${slot} = &`;
					emit_chained_base();
					status.code += `[`;
					build_node(access_func.params[0], status);
					status.code += `]; ${row_c} ${old} = *${slot};\n`;
					emit_row_free(status, target_type.elem, old);
					status.code += `*${slot} = ${fresh}; })`;
					break;
				}
				// A trait array's slot OWNS its boxed handle: the checker
				// hoisted the value into a trait-typed box temp, which moves
				// into the slot (its own teardown is spliced out) after the
				// displaced handle is destroyed + freed. Scope exit reclaims
				// the slots themselves (build_declaration_node's literal).
				const trait_slot = status.traits.find((t) => t.name === target_type.name);
				if (
					access_func.name === "set" &&
					trait_slot &&
					!target_type.elem &&
					!chained_nested &&
					access_func.params[1].node_type === "value"
				) {
					const id = (status.label_counter = (status.label_counter ?? 0) + 1);
					const slot = `_tset_${id}`;
					const box = (access_func.params[1] as ValueNode).value;
					status.code += `({ void **${slot} = &`;
					status.suppress_dereference = true;
					build_node(node.target, status);
					status.suppress_dereference = false;
					status.code += `[`;
					build_node(access_func.params[0], status);
					status.code += `]; ${trait_slot.name}_destroy(*${slot}); free(*${slot}); *${slot} = `;
					build_node(access_func.params[1], status);
					status.code += `; })`;
					splice_decl_from_c_scopes(status, box);
					break;
				}
				if (access_func.name === "set") {
					// A string-slot store deep-copies (below) — including a
					// chained nested STRING ROW slot (`g.at(1).set(0, "z")`):
					// the row owns its heap copies, so a raw pair store would
					// leak the displaced copy and strand rodata in a walked
					// slot. Only a level whose slots are row POINTERS
					// (`target_type.elem`) takes the plain pointer store.
					const set_is_string_slot = target_type.name === "string" && !target_type.elem;
					if (chained_nested && !set_is_string_slot) {
						emit_chained_base();
						status.code += `[`;
						build_node(access_func.params[0], status);
						status.code += `] = `;
						build_node(access_func.params[1], status);
						break;
					}
					// A string element array's slots are heap-OWNED (the literal
					// initializer strdup's each row; the scope-exit walk frees
					// them), so the store is the deep-copy form `Array_string.set`'s
					// raw body runs: reclaim the displaced slot's bytes, then
					// store a value the slot uniquely owns. A raw pair store would
					// leak the displaced row and double-free the donor local's
					// buffer at scope exit. Statement-expression so each operand
					// evaluates once; the value lands in a temp that owns exactly
					// one buffer — a fresh-heap producer result transfers as-is,
					// anything else is strdup'd (the struct-field store's
					// fresh_heap convention).
					if (set_is_string_slot) {
						const id = (status.label_counter = (status.label_counter ?? 0) + 1);
						const slot = `_iset_${id}`;
						const val = `_iset_v_${id}`;
						const fresh_heap = is_owned_heap_temp(access_func.params[1], status);
						status.code += `({ nomen_string* ${slot} = &`;
						if (chained_nested) {
							emit_chained_base();
						} else {
							status.suppress_dereference = true;
							build_node(node.target, status);
							status.suppress_dereference = false;
						}
						status.code += `[`;
						build_node(access_func.params[0], status);
						status.code += `]; nomen_string ${val} = `;
						if (!fresh_heap) {
							status.code += `nomen_str_dup(`;
						}
						build_node(access_func.params[1], status);
						if (!fresh_heap) {
							status.code += `)`;
						}
						status.code += `; free(${slot}->ptr); *${slot} = ${val}; })`;
						break;
					}
					// An owning value-struct slot (`Named[]`, `Named?[]`'s
					// wrapper): the stored value moves in, so the displaced
					// element is destroyed first — a raw store leaked it.
					const slot_struct = target_type.elem
						? undefined
						: structs_named(status.structs, target_type.name).find(
								(st) => !st.is_class && !st.is_simple_type && !st.is_generic,
							);
					if (slot_struct && struct_needs_destroy(slot_struct, status)) {
						const id = (status.label_counter = (status.label_counter ?? 0) + 1);
						const slot = `_sset_${id}`;
						const val = `_sset_v_${id}`;
						status.code += `({ struct ${slot_struct.name}* ${slot} = &`;
						status.suppress_dereference = true;
						build_node(node.target, status);
						status.suppress_dereference = false;
						status.code += `[`;
						build_node(access_func.params[0], status);
						status.code += `]; struct ${slot_struct.name} ${val} = `;
						build_node(access_func.params[1], status);
						status.code += `; `;
						emit_struct_destroys(status, slot_struct, `(*${slot})`);
						status.code += ` *${slot} = ${val}; })`;
						break;
					}
					status.suppress_dereference = true;
					build_node(node.target, status);
					status.suppress_dereference = false;
					status.code += `[`;
					build_node(access_func.params[0], status);
					status.code += `] = `;
					build_node(access_func.params[1], status);
					break;
				}
				if (access_func.name === "first") {
					status.code += `(`;
					status.suppress_dereference = true;
					build_node(node.target, status);
					status.suppress_dereference = false;
					status.code += `[0])`;
					break;
				}
				// slice on a plain C array: build a nomen_view (ptr, len) over
				// [start, end) using C pointer arithmetic (the element width is
				// implicit in the array's type). Statement-expression so each
				// operand evaluates once.
				if (access_func.name === "slice") {
					status.code += `({ nomen_view _r; long long _s = `;
					build_node(access_func.params[0], status);
					status.code += `; _r.ptr = (void*)(`;
					status.suppress_dereference = true;
					build_node(node.target, status);
					status.suppress_dereference = false;
					status.code += ` + _s); _r.len = (long long)(`;
					build_node(access_func.params[1], status);
					status.code += ` - _s); _r; })`;
					break;
				}
			}
			if (enum_node) {
				const enum_case = enum_node.cases.find((c) => c.name === access_func.name);
				if (enum_case) {
					// An owned class/trait LOCAL passed to a mv case
					// payload transfers ownership (check records the arg in
					// move_param_indices): splice its declaration out of the
					// scope frames so auto_free won't free the instance the
					// payload now owns (double-free).
					if (access_func.move_param_indices?.length) {
						for (const idx of access_func.move_param_indices) {
							const arg = access_func.params[idx];
							if (arg?.node_type !== "value") continue;
							// A `string` donor keeps caller ownership: the case
							// ctor STRDUPS a string payload (a string payload is
							// an OWNED copy — build_enum_node), so the original
							// must still be freed here at scope exit. Resolve the
							// type from the declaration (a bare variable
							// reference's ValueNode.type is unset
							// post-monomorphization) — mirrors the method-call
							// move_param gate below.
							const decl_hit = find_decl_in_c_scopes(status, (arg as ValueNode).value);
							const donor_tname =
								decl_hit?.frame[decl_hit.index].type?.name ?? (arg as ValueNode).type?.name;
							if (donor_tname === "string") continue;
							if (move_enum_payload_arg(arg, decl_hit?.frame[decl_hit.index].type, status))
								continue;
							if (decl_hit) release_payload_donor(decl_hit, status);
						}
					}
					// The enum-payload in-place tranche (PERF_PLAN item 7): a
					// stamped construction's string payload arguments are all
					// direct calls (checker whole-site rule), and every C
					// string call result is a fresh heap buffer the caller
					// owns — the take variant claims them as the payloads
					// instead of strdup'ing. Unstamped sites keep `_init`
					// (its strdup makes the payload independent of the
					// argument's storage); the take definition buffers at
					// file scope (ensure_enum_case_take_c).
					// A specialized generic body (`Result<T, E>.ok(self.unpack(n))`)
					// was checked while the payload was still `T`, so its call
					// argument was never hoisted into a freed temp: when every
					// string payload's argument is still a call, take them too.
					const is_string_param = (p: { type?: Type }): boolean =>
						p.type?.name === "string" && !p.type.is_view && !p.type.is_array;
					const is_call_arg = (a: BaseNode | undefined): boolean =>
						a?.node_type === "func_call" ||
						(a?.node_type === "access" && (a as AccessNode).access?.node_type === "access_func");
					const unhoisted_calls = enum_case.params.every(
						(p, i) => !is_string_param(p) || is_call_arg(access_func.params[i]),
					);
					const take_case =
						((access_func.in_place_payload_indices?.length ?? 0) > 0 || unhoisted_calls) &&
						enum_case.params.some(is_string_param);
					if (take_case) {
						ensure_enum_case_take_c(enum_node, enum_node.cases.indexOf(enum_case), status);
					}
					// A TRAIT-typed case payload rides as an owned heap handle,
					// so a concrete value-struct conformer argument is boxed.
					status.code += `${enum_node.name}_${enum_case.name}_init${take_case ? "_take" : ""}(`;
					for (let i = 0; i < access_func.params.length; i++) {
						if (i > 0) {
							status.code += ", ";
						}
						if (
							try_emit_boxed_trait_arg_c(
								status,
								access_func.params[i],
								enum_case.params[i]?.type.name,
							)
						) {
							continue;
						}
						build_node(access_func.params[i], status);
					}
					status.code += ")";
					break;
				}
			}
			// Borrow-position `to_string()` elision (STRING_PLAN tranche 3): the
			// checker verified the consumer takes the receiver's bytes as a plain
			// `string` borrow and cannot mutate them — emit the receiver
			// expression itself instead of `string_to_string(receiver)` (strdup);
			// no temporary is created, so nothing is freed.
			if (
				access_func.borrow_to_string &&
				target_type.name === "string" &&
				!target_type.is_view &&
				!target_type.is_array
			) {
				build_node(node.target, status);
				break;
			}
			// `.to_string()` on a string-typed receiver compiles to
			// `string_to_string(receiver)`, whose _raw_ body strdups its
			// argument and returns a fresh owned copy. When the receiver is
			// itself an owned heap temporary (e.g. a method call like
			// `f.greet().to_string()` used inside a string interpolation),
			// the strdup'd input leaks — nobody frees it. Wrap in a clang
			// statement-expression that frees the temporary after
			// string_to_string has copied it.
			if (
				access_func.name === "to_string" &&
				target_type.name === "string" &&
				is_owned_heap_temp(node.target, status)
			) {
				const id = (status.label_counter = (status.label_counter ?? 0) + 1);
				const tmp = `_sts_${id}`;
				status.code += `({ nomen_string ${tmp} = `;
				build_node(node.target, status);
				status.code += `; nomen_string _sto_${id} = string_to_string(${tmp}); free(${tmp}.ptr); _sto_${id}; })`;
				break;
			}
			if (
				access_func.name === "to_string" &&
				(status.enums.find((e) => e.name === target_type.name) ||
					status.bitsets.find((b) => b.name === target_type.name))
			) {
				const enum_node_for_ts = status.enums.find((e) => e.name === target_type.name);
				status.code += `int_to_string(`;
				build_node(node.target, status);
				if (enum_node_for_ts?.has_associated_data) {
					status.code += `.tag`;
				}
				status.code += ")";
				break;
			}
			// to_string on a fixed-size C array (e.g. `Array(1, 2, 3)` which
			// is lowered to `long arr[3] = {1, 2, 3}`). The array is NOT an
			// Array<T> struct, so Array_int_to_string can't be called. Instead,
			// inline a GCC statement expression that iterates the elements,
			// calls `<elem>_to_string` on each, and appends the results at a
			// tracked write cursor (memcpy of the known length). The old body
			// did realloc + strcat per element — strcat rescans the whole
			// accumulator, O(n²) in the element count.
			if (access_func.name === "to_string" && target_type.is_array && target_type.length) {
				const elem_name = target_type.name;
				const to_string_fn = `${elem_name}_to_string`;
				const len = (target_type.length as any).value || "0";
				// Heap arrays (struct Array_T*) store data past the header struct;
				// fixed-size C arrays (T arr[N]) index directly.
				const target_name =
					node.target.node_type === "value" ? (node.target as ValueNode).value : "";
				const is_heap = !!target_name && !!status.heap_array_vars?.has(target_name);
				// Pre-size for the scalar case (an int/bool to_string fits in
				// 21 bytes); the geometric grow covers longer elements.
				// A nested array's elements are heap-array pointers.
				const elem_c = target_type.elem ? `struct Array_${elem_name}*` : c_type(elem_name);
				status.code += `({ long long _ts_c = ${len} * 21 + 1; char* _ts_r = (char*)malloc(_ts_c); long long _ts_n = 0; for (long long _i = 0; _i < ${len}; _i++) { nomen_string _s = `;
				status.code += target_type.elem ? `({ ${elem_c} _ts_e = ` : `${to_string_fn}(`;
				if (is_heap) {
					status.code += `((${elem_c}*)((char*)`;
					build_node(node.target, status);
					status.code += ` + sizeof(struct Array_${elem_name})))[_i]`;
				} else {
					build_node(node.target, status);
					status.code += `[_i]`;
				}
				status.code += target_type.elem
					? `; ${heap_array_to_string("_ts_e", target_type.elem, 0)}; })`
					: `)`;
				status.code += `; if (_ts_n + _s.len + 1 > _ts_c) { while (_ts_c < _ts_n + _s.len + 1) _ts_c *= 2; _ts_r = (char*)realloc(_ts_r, _ts_c); } memcpy(_ts_r + _ts_n, _s.ptr, _s.len); _ts_n += _s.len; free(_s.ptr); } _ts_r[_ts_n] = 0; (nomen_string){ _ts_r, _ts_n }; })`;
				status.last_result_is_heap = true;
				break;
			}
			// The same for a heap array whose length is only known at run
			// time (`a * 2`, `grid.copy()`): read it from the header.
			if (access_func.name === "to_string" && target_type.is_array && !target_type.length) {
				status.code += `({ struct Array_${target_type.name}* _ts_t = `;
				build_node(node.target, status);
				status.code += `; ${heap_array_to_string("_ts_t", target_type, 0)}; })`;
				status.last_result_is_heap = true;
				break;
			}
			if (trait) {
				// Dispatch through the vtable: resolve the concrete function
				// pointer via _get_trait_func(obj, trait_index, func_index),
				// then call it. The function-pointer cast is derived from the
				// trait method's declared signature so the call type-checks for
				// any return type or arity. The vtable entry conforms to that
				// signature: `self` (a struct pointer) appears only when the
				// trait method declares it, followed by each real parameter.
				// Struct/trait parameters are passed by pointer, matching how
				// concrete methods lower them.
				const trait_func = trait.functions.find((f) => f.name == access_func.name)!;
				const trait_index = trait_slot(status, trait);
				const func_index = trait.functions.indexOf(trait_func);
				const has_self = trait_func.params.some((p) => p.is_self_param);

				// Devirtualization (PERF_PLAN item 11): the checker proved this
				// receiver's binding holds one known conformer. Call the symbol
				// the vtable slot holds DIRECTLY instead of resolving through
				// _get_trait_func: the conformer's own method when it defines
				// one, else the trait's DEFAULT body (`${Trait}_${method}`) it
				// inherits. Re-derived here so the stamp and the lowering
				// can't drift; the receiver expression, argument lowering, and
				// every wrapper below stay the dispatch path's own.
				const devirt_struct = structs_named(status.structs, access_func.devirtualized_class).find(
					(s) => !s.is_generic,
				);
				const devirt_defines = !!devirt_struct?.functions.some((f) => f.name === access_func.name);
				const devirt_label =
					devirt_struct && (devirt_defines || trait_func.has_body)
						? `${devirt_defines ? devirt_struct.name : trait.name}_${access_func.name}`
						: undefined;

				// An INLINE capturing lambda argument to the func-typed
				// parameter is a one-shot heap descriptor the callee only
				// borrows (CLOSURE.md) — capture each into a wrapper-declared
				// temp at its argument position and reclaim once the dispatch
				// returns. The wrapper opens here (outside the receiver temp's
				// own statement expression) and closes after the dispatch.
				const trait_callee_params = trait_func.params.filter((p) => !p.is_self_param);
				const lambda_arg_temps = new Map<number, string>();
				for (let i = 0; i < access_func.params.length; i++) {
					const p = access_func.params[i];
					if (p.node_type !== "func") continue;
					if (!(p as FunctionNode).captures?.length) continue;
					const tp = trait_callee_params[i];
					if (!tp || !(tp.func_params || tp.func_return_type)) continue;
					lambda_arg_temps.set(i, next_lambda_arg_temp(p as FunctionNode));
				}
				if (lambda_arg_temps.size > 0) {
					status.code += `({ `;
					for (const tmp of lambda_arg_temps.values()) {
						status.code += lambda_arg_decl(tmp, status);
					}
				}
				let lambda_ret_tmp: string | undefined;

				// A generic trait's method signature references its type params
				// (e.g. `out T`), which are unresolved at the trait level. The
				// per-conformer default bodies are synthesized + substituted, so
				// the vtable entry returns the concrete type — but this dispatch
				// cast is derived from the trait's declared signature, so it
				// would emit an unknown C type (`T`). Resolve each type param
				// against the receiver's declared type args when present
				// (`Box<int>` → T=int), falling back to the erased word type
				// (`long`) for a bare erased trait receiver.
				const trait_subst = new Map<string, string>();
				if (trait.type_params.length > 0) {
					for (let k = 0; k < trait.type_params.length; k++) {
						const arg = target_type?.type_args?.[k]?.name;
						trait_subst.set(trait.type_params[k], arg || "long long");
					}
				}
				const subst_c_type = (name: string): string => {
					const resolved = trait_subst.get(name) || name;
					const is_struct = !!structs_named(status.structs, resolved).find(
						(s) => !s.is_simple_type,
					);
					return is_struct ? `struct ${resolved}` : c_type(resolved);
				};

				// Nested too: `out Task<T>` through a `Spawnable<int>` receiver
				// is `Task_int`, not the generic `Task`.
				const bound_name = (t: Type): string => {
					const name = trait_subst.get(t.name) || t.name;
					return t.type_args?.length
						? mono_type_name(
								name,
								t.type_args.map((a) => new Type(bound_name(a))),
							)
						: name;
				};
				const ret_name = trait_func.return_type?.name
					? bound_name(trait_func.return_type)
					: trait_func.return_type?.name;
				const ret_is_struct =
					!!ret_name && !!structs_named(status.structs, ret_name).find((s) => !s.is_simple_type);
				const ret_c = !trait_func.return_type?.name
					? "void"
					: ret_is_struct
						? `struct ${ret_name}`
						: c_type(ret_name);
				// The ret-forward temp is decided here (after the dispatch's own
				// return type is known): when the owned-receiver path below
				// already forwards the result (`recv_ret_temp`), its yield
				// doubles as ours.
				const lambda_ret_forwardable = lambda_arg_temps.size > 0 && ret_c !== "void";

				const cast_params: string[] = [];
				if (has_self) cast_params.push("void *");
				for (const p of trait_func.params) {
					if (p.is_self_param) continue;
					const resolved_p = bound_name(p.type);
					const is_struct_or_trait =
						!!structs_named(status.structs, resolved_p).find((s) => !s.is_simple_type) ||
						!!status.traits.find((t) => t.name === resolved_p);
					// (A `ref` parameter takes the address of the caller's variable.)
					const is_pointer = is_struct_or_trait || p.is_ref || p.type.is_ref;
					cast_params.push(is_pointer ? "void *" : subst_c_type(p.type.name));
				}
				const cast = `(${ret_c} (*)(${cast_params.join(", ") || "void"}))`;

				// An rvalue receiver (a call result, e.g.
				// `rules.at_or_panic(0).name()`): the call already yields the
				// instance pointer, so taking `&` is both invalid C and the
				// wrong value — and emitting the call twice would duplicate
				// side effects. Materialize it once into a statement-expression
				// temp and reuse that slot for both the vtable lookup and the
				// self argument. (Plain values and field accesses are lvalues
				// and keep the address-of path below.)
				const recv_is_rvalue =
					node.target.node_type === "func_call" ||
					(node.target.node_type === "access" &&
						(node.target as AccessNode).access.node_type === "access_func");
				let recv_temp: string | undefined;
				let recv_temp_owned = false;
				let recv_ret_temp: string | undefined;
				if (recv_is_rvalue) {
					const saved = begin_code_scratch(status);
					status.suppress_dereference = true;
					build_node(node.target, status);
					status.suppress_dereference = false;
					const recv_expr = end_code_scratch(status, saved);
					const id = (status.label_counter = (status.label_counter ?? 0) + 1);
					recv_temp = `_trrecv_${id}`;
					status.code += `({ void *${recv_temp} = (void*)(${recv_expr}); `;
					// An owned receiver (a `mv out T` call like pop()): the
					// temp owns the instance, so it must be destroyed after
					// the dispatch — mirroring the scope-exit reclaim an
					// owned trait-typed local gets. The dispatch result is
					// carried out in its own temp so the free can run last.
					recv_temp_owned =
						node.target.node_type === "access" &&
						!!((node.target as AccessNode).access as AccessFunctionCallNode).owned_return;
					if (recv_temp_owned && ret_c !== "void") {
						recv_ret_temp = `_trret_${id}`;
						status.code += `${ret_c} ${recv_ret_temp} = `;
					}
				}
				// Forward the dispatch value out of the lambda wrapper (the
				// dispose arms after the call would otherwise void it).
				if (lambda_ret_forwardable && !recv_ret_temp) {
					lambda_ret_tmp = next_lambda_ret_temp();
					status.code += `${ret_c} ${lambda_ret_tmp} = `;
				}

				if (devirt_label) {
					status.code += `${devirt_label}(`;
				} else {
					status.code += `(${cast}_get_trait_func(`;
					if (recv_temp) {
						status.code += `(void *)${recv_temp}`;
					} else {
						build_vtable_target(node.target, status);
					}
					status.code += `, ${trait_index}, ${func_index}))(`;
				}

				// Receiver pointer is the first call argument only when the
				// method declares self.
				let need_comma = false;
				if (has_self) {
					if (recv_temp) {
						status.code += `(void *)${recv_temp}`;
					} else {
						build_vtable_target(node.target, status);
					}
					need_comma = true;
				}
				for (let i = 0; i < access_func.params.length; i++) {
					if (need_comma) status.code += ", ";
					need_comma = true;
					// An inline capturing lambda arg: capture its one-shot heap
					// descriptor into the wrapper temp (handled before the
					// type-based routing — the lambda's VALUE-node type is its
					// RETURN type and must not select the struct/erasure paths).
					const lambda_tmp = lambda_arg_temps.get(i);
					if (lambda_tmp) {
						status.code += `(${lambda_tmp} = `;
						build_node(access_func.params[i], status);
						status.code += `)`;
						continue;
					}
					const param_type = type_from_value_node(access_func.params[i]);
					if (param_type.name === "string" && is_view_value(access_func.params[i], status)) {
						c_view_key_arg(access_func.params[i], status);
						continue;
					}
					const param_value =
						access_func.params[i].node_type === "value"
							? (access_func.params[i] as ValueNode).value
							: "";
					// An array argument (`Array<Rec>`) is a pointer, whatever its element.
					const arg_is_struct_or_trait =
						(!param_type.is_array &&
							!!structs_named(status.structs, param_type.name).find((s) => !s.is_simple_type)) ||
						!!status.traits.find((t) => t.name === param_type.name) ||
						!!status.class_vars?.has(param_value);
					if (arg_is_struct_or_trait) {
						// A `ref T` callee param (T a class/trait) takes the
						// caller's SLOT by pointer (`T **`). An arg that is
						// itself a `ref` param already IS the slot pointer —
						// forward it as-is. A plain class LOCAL is a single
						// `T *` — pass `&local` (dropping the address-of made
						// the callee dereference the instance as the slot).
						// A non-ref `T` param takes the instance pointer: a
						// class/trait-backed arg passes bare, a value-struct
						// arg passes by pointer (`&`).
						const non_self_trait_params = trait_func.params.filter((p) => !p.is_self_param);
						const trait_param = non_self_trait_params[i];
						const callee_wants_ref = !!(
							trait_param &&
							(trait_param.is_ref || trait_param.type?.is_ref)
						);
						const arg_is_ref_slot =
							!!status.ref_class_params?.has(param_value) ||
							!!status.function_ref_params?.has(param_value);
						if (callee_wants_ref) {
							if (arg_is_ref_slot) {
								status.suppress_dereference = true;
							} else {
								status.code += "&";
							}
						} else {
							const arg_is_class_backed =
								!!structs_named(status.structs, param_type.name).find((s) => s.is_class) ||
								!!status.traits.find((t) => t.name === param_type.name) ||
								!!status.class_vars?.has(param_value);
							if (!arg_is_class_backed) {
								status.code += "&";
							} else {
								status.suppress_dereference = true;
							}
						}
						build_node(access_func.params[i], status);
						status.suppress_dereference = false;
					} else if (access_func.ref_param_indices?.includes(i)) {
						const is_pointer = !!status.function_ref_params?.has(param_value);
						if (is_pointer) {
							status.suppress_dereference = true;
						} else if (!is_decaying_array_arg(access_func.params[i], param_type, status)) {
							status.code += "&";
						}
						build_node(access_func.params[i], status);
						status.suppress_dereference = false;
					} else {
						build_node(access_func.params[i], status);
					}
				}
				status.code += `)`;
				if (lambda_arg_temps.size > 0) {
					for (const tmp of lambda_arg_temps.values()) {
						status.code += `; ${closure_dispose_arm(tmp)}`;
					}
					if (lambda_ret_tmp) status.code += `; ${lambda_ret_tmp}`;
					if (!recv_temp) {
						// No receiver statement expression: this wrapper is the
						// only one — close it here.
						status.code += `; })`;
					}
				}
				if (recv_temp) {
					if (recv_temp_owned) {
						status.code += `; ${trait.name}_destroy(${recv_temp}); free(${recv_temp})`;
						if (recv_ret_temp) {
							status.code += `; ${recv_ret_temp}`;
						}
					}
					status.code += `; })`;
				}
			} else {
				let method_type: Type | undefined = target_type;
				if (!method_type?.name && node.target.node_type === "access") {
					method_type = resolve_access_field_type(node.target as AccessNode, status);
				}
				// If the AccessFieldNode type is an unresolved generic (e.g.
				// Buffer<T> inside a monomorphized method body whose node
				// types were not substituted), try resolving from the struct
				// definition directly — the field's type WAS rewritten during
				// monomorphization (Buffer<T> → HandleBuffer_Animal).
				if (
					method_type?.type_args?.length &&
					node.target.node_type === "access" &&
					!structs_named(status.structs, mono_type_name(method_type!)).find((s) => !s.is_generic)
				) {
					const resolved = resolve_access_field_type(node.target as AccessNode, status);
					if (resolved?.name) method_type = resolved;
				}
				let mono_struct_name = method_type?.is_array
					? "Array_" + method_type.name
					: method_type
						? mono_type_name(method_type)
						: "";
				if (
					!access_func.mangled_name &&
					mono_struct_name &&
					!structs_named(status.structs, mono_struct_name).find((s) => !s.is_generic)
				) {
					// The checker resolved the call against THIS call site's
					// monomorphization (`Array.with(Point(), n)` → Array_Point),
					// so the struct that OWNS the resolved method is the truth.
					// The name-prefix scan below cannot tell several element
					// monos apart — with more than one `Array.with` element type
					// in a program it emitted one mono's label for every call.
					const owner = access_func.resolved_function
						? status.structs.find(
								(s) => !s.is_generic && s.functions.includes(access_func.resolved_function!),
							)
						: undefined;
					if (owner) {
						mono_struct_name = owner.name;
					} else {
						const sname = mono_struct_name + "_";
						const specialized = status.structs.find(
							(s) =>
								s.name.startsWith(sname) &&
								!s.is_generic &&
								s.functions.find((f) => f.name === access_func.name),
						);
						if (specialized) mono_struct_name = specialized.name;
					}
				}
				// Look up the target method to detect type erasure (class
				// pointer passed to a type-erased long parameter, e.g.
				// HandleBuffer.store_int).
				const target_struct_for_method = mono_struct_name
					? structs_named(status.structs, mono_struct_name).find((s) => !s.is_generic)
					: undefined;
				const target_method = target_struct_for_method?.functions.find(
					(f) => f.name === access_func.name,
				);
				string_transfer_callee = target_method;
				// A value-struct method may overwrite the receiver's plain
				// string fields through `self` — writes the caller's
				// heap_string_fields records can't reflect (the method can't
				// know the displaced values' ownership; see the
				// `target_var !== "self"` gate in build_assignment_node). Drop
				// the records for the fields the method writes so the
				// receiver's scope-exit cleanup never frees a value the method
				// replaced with a non-heap one. Conservative: a heap value the
				// method wrote leaks instead of being freed.
				if (
					node.target.node_type === "value" &&
					target_struct_for_method &&
					!target_struct_for_method.is_class &&
					target_method
				) {
					drop_self_written_string_field_records(
						status,
						(node.target as ValueNode).value,
						scan_self_string_field_writes(target_struct_for_method, target_method),
					);
				}
				let self_offset = target_method?.params?.some((p) => p.is_self_param) ? 1 : 0;
				// If the method doesn't exist on the struct, check if it's a
				// trait default method inherited by this struct.
				let trait_default_label = "";
				let trait_default_func: FunctionNode | undefined;
				if (mono_struct_name && !access_func.mangled_name) {
					const struct_node = structs_named(status.structs, mono_struct_name).find(
						(s) => !s.is_generic,
					);
					if (struct_node && !struct_node.functions.find((f) => f.name === access_func.name)) {
						for (const trait_name of struct_node.traits) {
							const trait = status.traits.find((t) => t.name === trait_name);
							if (trait) {
								const trait_func = trait.functions.find(
									(f) => f.name === access_func.name && f.has_body,
								);
								if (trait_func) {
									trait_default_label = `${trait_name}_${access_func.name}`;
									trait_default_func = trait_func;
									string_transfer_callee = trait_func;
									self_offset = trait_func.params.some((p) => p.is_self_param) ? 1 : 0;
									break;
								}
							}
						}
					}
				}
				// Extra `ref` value-struct params: the method's stores through
				// them write caller-owned storage — transfer the records so the
				// ARGUMENT's owner frees the stored copies (the callee's own
				// records die at return).
				{
					const ref_method = target_method ?? trait_default_func;
					if (ref_method) {
						transfer_ref_param_field_records(
							ref_method,
							(access_func.params ?? []) as BaseNode[],
							status,
							(name) =>
								!!find_decl_in_c_scopes(status, name) &&
								!status.function_ref_params?.has(name) &&
								!status.ref_class_params?.has(name) &&
								!status.class_vars?.has(name),
						);
					}
				}
				// An INLINE capturing lambda argument to the func-typed
				// parameter is a one-shot heap descriptor the callee only
				// borrows (CLOSURE.md) — capture each into a wrapper-declared
				// temp at its argument position and reclaim once the call
				// returns. The wrapper opens before the receiver/array
				// statement expressions and closes after the call.
				const method_callee_params = (target_method ?? trait_default_func)?.params?.filter(
					(p) => !p.is_self_param,
				);
				const lambda_arg_temps = new Map<number, string>();
				for (let i = 0; i < access_func.params.length; i++) {
					const p = access_func.params[i];
					if (p.node_type !== "func") continue;
					if (!(p as FunctionNode).captures?.length) continue;
					const mp = method_callee_params?.[i];
					if (!mp || !(mp.func_params || mp.func_return_type)) continue;
					lambda_arg_temps.set(i, next_lambda_arg_temp(p as FunctionNode));
				}
				// A raw array handed to an Array method's `Array<T>` param gets a
				// header temp. Opened before the lambda wrapper so it closes
				// after it (the temps must outlive the whole call).
				const arg_wraps = mono_struct_name.startsWith("Array_")
					? array_arg_wraps(
							access_func.params,
							(target_method ?? trait_default_func)?.params?.slice(self_offset),
							status,
						)
					: undefined;
				if (arg_wraps) status.code += arg_wraps.prefix;
				if (lambda_arg_temps.size > 0) {
					status.code += `({ `;
					for (const tmp of lambda_arg_temps.values()) {
						status.code += lambda_arg_decl(tmp, status);
					}
				}
				const lambda_ret_c =
					lambda_arg_temps.size > 0
						? c_return_type((target_method ?? trait_default_func)?.return_type, status)
						: undefined;
				const lambda_ret_tmp =
					lambda_ret_c && lambda_ret_c !== "void" ? next_lambda_ret_temp() : undefined;
				const label =
					access_func.mangled_name ||
					trait_default_label ||
					`${mono_struct_name}_${access_func.name.replace(/#/g, "")}`;
				// A non-heap Array receiver must be wrapped in a header temp
				// before the callee's `struct Array_<T>* self` (see
				// array_receiver_wrap) — decided here so the statement
				// expression can surround the call text emitted below.
				const array_wrap = array_receiver_wrap(
					node,
					method_type,
					target_method,
					mono_struct_name,
					status,
				);
				if (array_wrap) {
					status.code += array_wrap.prefix;
				}
				// A chained spawn-class construction receiver
				// (`Thread(fn(args)).start()`) is a TEMPORARY instance: the
				// launch transfers its handles out (the instance's #destroy
				// is then a no-op) and the instance itself must be freed —
				// the call is wrapped in a statement expression that does
				// exactly that. A stored binding is freed by its owner.
				// ASYNC.md: the old build_thread_start /
				// build_thread_detach `target_is_temp` free, moved to the
				// receiver emission now that start/detach are ordinary
				// methods. Keyed on the construction flags, never the name.
				const ctor_target_node =
					node.target.node_type === "func_call"
						? (node.target as unknown as {
								is_thread_ctor?: boolean;
								is_fiber_ctor?: boolean;
								is_awaitable_ctor?: boolean;
							})
						: undefined;
				const ctor_temp_receiver = !!(
					ctor_target_node &&
					(ctor_target_node.is_thread_ctor ||
						ctor_target_node.is_fiber_ctor ||
						ctor_target_node.is_awaitable_ctor)
				);
				let ctor_temp_free: string | undefined;
				let ctor_temp_val: string | undefined;
				if (ctor_temp_receiver) {
					const id = (status.label_counter = (status.label_counter ?? 0) + 1);
					ctor_temp_free = `_ctorr_${id}`;
					const ctor_mono = mono_type_name(type_from_value_node(node.target));
					status.code += `({ struct ${ctor_mono} *${ctor_temp_free} = `;
					{
						const saved_suppress = status.suppress_dereference;
						status.suppress_dereference = true;
						build_node(node.target, status);
						status.suppress_dereference = saved_suppress;
					}
					status.code += `; `;
					// A non-void launch yields Task<T>: capture the call's
					// result into a temp so the free can follow the call and
					// the statement expression still yields the handle (the
					// last EXPRESSION statement is the value). The type comes
					// from the call's substituted type (the method's declared
					// return is still generic — `Task<T>`).
					const ret = (target_method ?? trait_default_func)?.return_type;
					if (ret?.name && ret.name !== "void") {
						const mono_ret = mono_type_name(access_func.type);
						const ret_is_ptr =
							!!structs_named(status.structs, mono_ret).find((s) => s.is_class) ||
							!!status.traits.find((t) => t.name === mono_ret);
						const ret_c = ret_is_ptr ? `struct ${mono_ret} *` : c_type(mono_ret);
						ctor_temp_val = `_ctorv_${id}`;
						status.code += `${ret_c} ${ctor_temp_val} = `;
					}
				}
				// A string-yielding rvalue receiver (`make_string().to_lowercase()`,
				// `list.at_or_panic(0).to_lowercase()`): EVERY string return hands
				// the caller a fresh heap copy (the return boundary strdups
				// literals and container borrows alike — build_return_node), so an
				// inline receiver expression is an OWNED temp the call site must
				// free. Wrap the call in a statement expression that materializes
				// the receiver once and frees it after the call consumes it.
				// Call-site borrow accessors (`at`/`first`/`load` without
				// owned_return) and view-typed results are not owned — pass them
				// through as before. (The spawn-ctor receiver above has its own
				// free; a string receiver can never be one of those.)
				// A string operator receiver (`(name ?? "").to_lowercase()`,
				// `(a + b).trim()`) is owned the same way: `??` dups or yields a
				// fresh producer, and `+` builds a new buffer.
				let recv_unwrapped = node.target;
				while (recv_unwrapped.node_type === "grouped") {
					recv_unwrapped = (recv_unwrapped as unknown as { value: typeof node.target }).value;
				}
				const owned_string_recv =
					!ctor_temp_receiver &&
					(node.target.node_type === "func_call" ||
						(node.target.node_type === "access" &&
							(node.target as AccessNode).access.node_type === "access_func") ||
						(recv_unwrapped.node_type === "op" && is_owned_heap_temp(recv_unwrapped, status))) &&
					method_type?.name === "string" &&
					!method_type.is_view &&
					!method_type.is_array &&
					!is_string_borrow(node.target);
				let owned_recv_temp: string | undefined;
				let owned_recv_val: string | undefined;
				if (owned_string_recv) {
					const id = (status.label_counter = (status.label_counter ?? 0) + 1);
					owned_recv_temp = `_osrecv_${id}`;
					status.code += `({ nomen_string ${owned_recv_temp} = `;
					{
						// The receiver's own value: a `ref` or borrowed name inside
						// it (`for f of xs { f.trim().to_uppercase() }`) is read.
						const saved_suppress = status.suppress_dereference;
						status.suppress_dereference = false;
						build_node(node.target, status);
						status.suppress_dereference = saved_suppress;
					}
					status.code += `; `;
					// A non-void method yields its result: capture it so the free
					// can follow the call and the statement expression still
					// yields the value (same shape as the launch capture above).
					const recv_ret_c = c_return_type(
						(target_method ?? trait_default_func)?.return_type ?? access_func.type,
						status,
					);
					if (recv_ret_c !== "void") {
						owned_recv_val = `_osrecvv_${id}`;
						status.code += `${recv_ret_c} ${owned_recv_val} = `;
					}
				}
				if (lambda_ret_tmp) {
					status.code += `${lambda_ret_c} ${lambda_ret_tmp} = `;
				}
				// Null-preserving `.copy()` on a `string?` receiver (the checker
				// stamps the result `string?`): null in → null out. A plain call
				// would strdup/malloc a null receiver into a non-null empty
				// string — guard the call on the ptr half and yield a zero pair
				// for null. An owned-rvalue receiver already materialized its
				// pair into a wrapper temp (`owned_recv_temp`): reuse that pair
				// for the guard, and the wrapper's post-call free stays correct
				// (free(0) is a no-op).
				let ncp_tmp: string | undefined;
				if (
					!access_func.is_static &&
					access_func.name === "copy" &&
					access_func.params.length === 0 &&
					method_type?.name === "string" &&
					method_type.is_nullable &&
					!method_type.is_view &&
					!method_type.is_array &&
					!ctor_temp_free &&
					!array_wrap
				) {
					if (owned_recv_temp) {
						ncp_tmp = owned_recv_temp;
						status.code += `(${owned_recv_temp}.ptr != 0 ? `;
					} else {
						const id = (status.label_counter = (status.label_counter ?? 0) + 1);
						ncp_tmp = `_ncp_${id}`;
						status.code += `({ nomen_string ${ncp_tmp} = `;
						build_node(node.target, status);
						status.code += `; (${ncp_tmp}.ptr != 0 ? `;
					}
				}
				// In-place push — donor form: the preceding
				// declaration constructed the element into the slot, so this
				// statement is just the length bump. The checker's
				// statement-position stamp keeps this out of expression
				// contexts.
				if (access_func.in_place_donor_name !== undefined) {
					const path = in_place_receiver_path(node.target);
					const bump = access_func.in_place_push_bump_field;
					if (path && !path.fields.length && bump) {
						status.code += `${path.root}.${bump} += 1L`;
						return;
					}
					// Field-path donor: the spelling must resolve exactly as
					// the stamped declaration resolved it (the same walk) —
					// otherwise both fall back to the ordinary lowering.
					if (path && bump) {
						const root_struct = field_path_root_struct(status, node.target);
						const walk = root_struct
							? in_place_field_path_owners(root_struct, path.fields, status.structs)
							: undefined;
						if (walk) {
							const expr = c_field_path_spelling(
								path.root,
								path.fields,
								walk.class_hops,
								status.function_ref_params?.has(path.root) ?? false,
							);
							status.code += `${expr}.${bump} += 1L`;
							return;
						}
					}
				}
				// In-place push: reserve the new slot, construct the
				// argument call's result directly into it, bump the length. The
				// checker stamps the index only when the whole shape is provably
				// lowerable (bare local receiver, bl-free argument build,
				// string/value-struct element — build_common/in_place_push.ts);
				// any wrapper temp above means a context the splice must not
				// host, and the fall-through keeps the ordinary hoisted
				// lowering.
				if (
					access_func.in_place_push_index !== undefined &&
					access_func.in_place_store_kind === undefined &&
					!ctor_temp_free &&
					!owned_recv_temp &&
					!ncp_tmp &&
					!array_wrap &&
					lambda_arg_temps.size === 0
				) {
					const recv_type = type_from_value_node(node.target);
					const facts = in_place_push_facts(
						access_func,
						node.target,
						// The value-node type can still carry the GENERIC name
						// (`List`) at build time — the reserve label and the field
						// offsets are mono-name addressed. A field-path receiver
						// resolves through the struct-table walk in facts (the
						// value-node type cannot see through an access chain).
						recv_type ? mono_type_name(recv_type) : undefined,
						type_from_value_node(access_func.params[access_func.in_place_push_index]),
						status.structs,
						false,
						field_path_root_struct(status, node.target),
					);
					if (facts?.bump_field) {
						const elem_c = facts.elem_is_string ? "nomen_string" : `struct ${facts.elem_name}`;
						const recv_c = c_in_place_receiver(facts, status);
						status.code += `${c_function_name(`${facts.list_mono}_reserve`)}(&${recv_c}, 1L);\n`;
						// The container's raw append-slot primitive is the LHS —
						// the same contract for every container (List's inline
						// slot math moved into its own append_slot_ptr).
						status.code += `*( ${elem_c}*)(unsigned long long)${c_function_name(`${facts.list_mono}_append_slot_ptr`)}(&${recv_c}) = `;
						build_node(facts.arg, status);
						// No trailing terminator: the statement wrapper adds the
						// final `;\n` after the length bump.
						status.code += `;\n${recv_c}.${facts.bump_field} += 1L`;
						return;
					}
				}
				// A pushed string whose local owns its bytes: the slot takes the
				// pair and the local is marked moved (string_take_index), where
				// the push would copy the bytes and free the original.
				if (
					access_func.string_take_index !== undefined &&
					!ctor_temp_free &&
					!owned_recv_temp &&
					!ncp_tmp &&
					!array_wrap &&
					lambda_arg_temps.size === 0
				) {
					const arg = access_func.params[access_func.string_take_index];
					const name = arg.node_type === "value" ? (arg as ValueNode).value : undefined;
					const recv_type = type_from_value_node(node.target);
					const facts =
						name && string_transfer_donor_owns_heap(status, name)
							? in_place_push_facts(
									access_func,
									node.target,
									recv_type ? mono_type_name(recv_type) : undefined,
									type_from_value_node(arg) ?? status.variable_types?.get(name),
									status.structs,
									false,
									field_path_root_struct(status, node.target),
								)
							: undefined;
					if (name && facts?.bump_field && facts.elem_is_string) {
						const recv_c = c_in_place_receiver(facts, status);
						status.code += `${c_function_name(`${facts.list_mono}_reserve`)}(&${recv_c}, 1L);\n`;
						status.code += `*(nomen_string*)(unsigned long long)${c_function_name(`${facts.list_mono}_append_slot_ptr`)}(&${recv_c}) = `;
						build_node(arg, status);
						status.code += `;\n${recv_c}.${facts.bump_field} += 1L`;
						mark_string_donor_moved(status, name);
						return;
					}
				}
				// In-place store — the `set` siblings: `lst.set(i, f(x))` /
				// `map.set(k, f(x))` construct the value argument straight into
				// the destination slot instead of materializing a `_param_N`
				// temp, deep-copying it at the store, and freeing it at scope
				// exit (the checker's gates: build_common/in_place_push.ts, the
				// store stamp in check_function_call.ts). List/Buffer-shaped
				// containers: `slot_ptr(i)` addresses element i, the displaced
				// value is reclaimed through the slot (the destroy half of
				// replace — string free / guarded T_destroy / nothing for
				// trivially-destructible elements), then the construct
				// overwrites the slot. Map: `set_slot_ptr(key)` runs the whole
				// set preamble + probe with the key, does the insert
				// bookkeeping or the displaced reclaim, and returns the value
				// slot — the key precedes the value in evaluation order, so
				// the probe precedes the construct end to end.
				if (
					access_func.in_place_store_kind !== undefined &&
					access_func.in_place_push_index !== undefined &&
					!ctor_temp_free &&
					!owned_recv_temp &&
					!ncp_tmp &&
					!array_wrap &&
					lambda_arg_temps.size === 0
				) {
					const recv_type = type_from_value_node(node.target);
					const facts = in_place_push_facts(
						access_func,
						node.target,
						recv_type ? mono_type_name(recv_type) : undefined,
						type_from_value_node(access_func.params[access_func.in_place_push_index]),
						status.structs,
						!!recv_type?.is_array,
						field_path_root_struct(status, node.target),
					);
					if (facts) {
						const elem_c = facts.elem_is_string ? "nomen_string" : `struct ${facts.elem_name}`;
						// The earlier arguments (index / key), emitted once into
						// the slot primitive's call. The checker hoists every
						// non-bare-value argument, so these are plain loads at
						// build time — captured anyway rather than assumed.
						const saved_early = begin_code_scratch(status);
						for (let a = 0; a < access_func.in_place_push_index; a++) {
							if (a > 0) status.code += ", ";
							build_node(access_func.params[a], status);
						}
						const early_args = end_code_scratch(status, saved_early);
						// The displaced-value reclaim — exactly the destroy half
						// of Buffer.replace's specialized body: a string slot's
						// displaced pointer is freed; an owning value struct's
						// displaced value runs T_destroy, guarded on the `_vt`
						// constructed stamp (grown-but-unwritten and moved-out
						// slots are zeroed); a trivially-destructible element
						// needs nothing.
						let reclaim = "";
						if (facts.elem_is_string) {
							reclaim = "free(_nomen_islot->ptr);";
						} else {
							const elem_struct = structs_named(status.structs, facts.elem_name).at(0);
							if (
								elem_struct &&
								(has_string_fields(elem_struct, status) ||
									struct_needs_destroy(elem_struct, status))
							) {
								reclaim = `if (_nomen_islot->_vt) { ${facts.elem_name}_destroy(_nomen_islot); }`;
							}
						}
						const prim =
							access_func.in_place_store_kind === "set_slot_ptr"
								? `${facts.list_mono}_set_slot_ptr`
								: `${facts.list_mono}_slot_ptr`;
						// An Array receiver's element address is computed
						// inline (no core struct method to look up): a heap
						// array's local is `struct Array_<T>*` with the elements
						// after the 16-byte header; an inline (stack) array local
						// decays to its first element. Every struct container is
						// addressed through its own slot primitive.
						if (facts.receiver_is_array) {
							const elem_size_c = facts.elem_is_string
								? "nomen_string"
								: `struct ${facts.elem_name}`;
							const is_heap = !!status.heap_array_vars?.has(facts.receiver);
							const base = is_heap
								? `((${elem_size_c}*)((char*)${facts.receiver} + sizeof(struct ${facts.list_mono})))`
								: `((${elem_size_c}*)${facts.receiver})`;
							status.code += `{ ${elem_c}* _nomen_islot = ${base} + (${early_args}); `;
						} else {
							const recv_c = c_in_place_receiver(facts, status);
							status.code += `{ ${elem_c}* _nomen_islot = (${elem_c}*)(unsigned long long)${c_function_name(prim)}(&${recv_c}${early_args ? `, ${early_args}` : ""}); `;
						}
						if (reclaim) status.code += `${reclaim} `;
						status.code += `*_nomen_islot = `;
						build_node(facts.arg, status);
						// No trailing terminator: the statement wrapper adds the
						// final `;\n`.
						status.code += `; }`;
						return;
					}
				}
				status.code += `${label}(`;
				// A trait default method takes the TRAIT's `struct T *self`;
				// the conformer's instance pointer is the same address under
				// another struct type (-Wincompatible-pointer-types).
				const default_self_cast =
					!access_func.is_static && !!trait_default_label && self_offset === 1;
				if (default_self_cast) {
					status.code += `(struct ${trait_default_label.slice(0, -access_func.name.length - 1)} *)(`;
				}
				if (!access_func.is_static) {
					if (ctor_temp_free) {
						// The wrapped temp is already the instance pointer.
						status.code += ctor_temp_free;
					} else if (owned_recv_temp) {
						// The materialized owned-string receiver (see the wrap open).
						status.code += owned_recv_temp;
					} else if (ncp_tmp) {
						// The null-guard temp (see the wrap open).
						status.code += ncp_tmp;
					} else if (array_wrap) {
						status.code += array_wrap.self_expr;
					} else {
						// Emit the receiver (`self`) for a method call. A plain local
						// instance is passed by address (`&`); a pointer param/var is
						// forwarded as-is; a `ref` class param (`struct T **`) is
						// dereferenced once to yield the single pointer `self` expects.
						// A `ref self` method (e.g. string.set) takes the caller's slot
						// by pointer even for built-in types — its `T *self` param is
						// one indirection deeper than the by-value convention the
						// simple-type methods (string.at & co.) use.
						const method_self_is_ref = !!target_method?.params?.some(
							(p) => p.is_self_param && (p.is_ref || p.type?.is_ref),
						);
						// A `view T` receiver calling a method whose `self` is the
						// OWNED pair type (any string method on `view string`): the
						// view and the owned pair share the same 16-byte (ptr, len)
						// ABI, so alias the view into the callee's pair — no copy,
						// matching what aarch64 gets for free. Sound because
						// by-value self params are caller-owned (no string method
						// frees self). Statement-expression so the receiver
						// evaluates exactly once. (`ref self` methods are excluded
						// — they take the caller's slot by pointer below, and
						// views are read-only.)
						const method_self = target_method?.params?.find((p) => p.is_self_param);
						let rvalue_receiver_built = false;
						const view_receiver_alias =
							!method_self_is_ref &&
							!!method_type &&
							is_built_in_type(method_type.name) &&
							method_type.name === "string" &&
							!!method_self &&
							!method_self.type?.is_view &&
							is_view_value(node.target, status);
						if (!is_built_in_type(method_type?.name || "") || method_self_is_ref) {
							const target_value =
								node.target.node_type === "value" ? (node.target as ValueNode).value : "";
							// See field-access branch: self is a pointer whenever
							// it's in function_ref_params, so the generic check
							// covers it.
							const target_is_ref_class_param = !!status.ref_class_params?.has(target_value);
							const target_is_ref_param =
								!!status.function_ref_params?.has(target_value) ||
								!!status.class_vars?.has(target_value) ||
								!!status.heap_array_vars?.has(target_value);
							// A class-typed RECEIVER EXPRESSION (e.g. a container
							// element `rules.at(i)`) already evaluates to the
							// instance pointer — pass it as-is; `&expr` would be
							// `&` of an rvalue (clang: "cannot take the address of
							// an rvalue"). Mirrors build_vtable_target.
							const target_expr_type = type_from_value_node(node.target);
							const target_expr_is_class =
								!!target_expr_type?.name &&
								!!structs_named(status.structs, target_expr_type.name).find((s) => s.is_class);
							// A heap `Array<T>` receiver (an `Array<T>` FIELD, say)
							// is already the `struct Array_<T>*` its methods take.
							const target_expr_is_heap_array = !!target_expr_type?.is_array_heap;
							// A struct RVALUE receiver (`Point(2, 5).sum()`,
							// `make().sum()`, `(a + b).sum()`) has no address: materialize it as a
							// one-element compound literal, a block-scoped lvalue
							// that decays to the `struct T *` self expects.
							// An array's `at(i)` is the element itself, an lvalue
							// (`xs.at(0).bump()` changes the element): its address,
							// not a copy.
							const target_is_array_element =
								node.target.node_type === "access" &&
								(node.target as AccessNode).access.node_type === "access_func" &&
								((node.target as AccessNode).access as AccessFunctionCallNode).name === "at" &&
								!!type_from_value_node((node.target as AccessNode).target)?.is_array;
							const ungrouped_target = strip_groups(node.target);
							const target_is_rvalue_struct =
								!target_is_array_element &&
								(node.target.node_type === "func_call" ||
									ungrouped_target.node_type === "op" ||
									(node.target.node_type === "access" &&
										(node.target as AccessNode).access.node_type === "access_func")) &&
								!!target_expr_type?.name &&
								!target_expr_type.is_array &&
								!target_expr_type.is_nullable &&
								!target_expr_type.is_ref &&
								!!structs_named(status.structs, mono_type_name(target_expr_type)).find(
									(s) => !s.is_simple_type && !s.is_class,
								);
							if (target_is_rvalue_struct) {
								status.code += `(struct ${mono_type_name(target_expr_type)}[1]){ `;
								build_node(node.target, status);
								status.code += ` }`;
								status.suppress_dereference = false;
								rvalue_receiver_built = true;
							} else if (
								!target_is_ref_param &&
								!target_expr_is_class &&
								!target_expr_is_heap_array
							) {
								status.code += "&";
							} else if (target_is_ref_class_param) {
								// A `ref` class param is a double pointer (`struct T **`),
								// but the method's `self` is a single pointer. Leave
								// suppress_dereference off so build_value_node emits
								// `(*t)`, yielding the instance pointer self expects.
							} else {
								// target is already a pointer (var/ref param, or a
								// class-typed expression) — don't dereference it; we
								// want the pointer itself.
								status.suppress_dereference = true;
							}
						}
						if (rvalue_receiver_built) {
							// Built above as a compound literal.
						} else if (view_receiver_alias) {
							const id = (status.label_counter = (status.label_counter ?? 0) + 1);
							const tmp = `_vra_${id}`;
							status.code += `({ nomen_view ${tmp} = `;
							build_node(node.target, status);
							status.code += `; (nomen_string){ (char*)${tmp}.ptr, ${tmp}.len }; })`;
						} else {
							build_node(node.target, status);
						}
						status.suppress_dereference = false;
					}
				}
				if (default_self_cast) status.code += `)`;
				for (let i = 0; i < access_func.params.length; i++) {
					if (!access_func.is_static || i > 0) {
						status.code += ", ";
					}
					// An inline capturing lambda arg: capture its one-shot heap
					// descriptor into the wrapper temp (handled before the
					// type-based routing — the lambda's VALUE-node type is its
					// RETURN type and must not select the struct/erasure paths).
					const lambda_tmp = lambda_arg_temps.get(i);
					if (lambda_tmp) {
						status.code += `(${lambda_tmp} = `;
						build_node(access_func.params[i], status);
						status.code += `)`;
						continue;
					}
					const wrapped_arg = arg_wraps?.args.get(i);
					if (wrapped_arg) {
						status.code += wrapped_arg;
						continue;
					}
					// A variadic pack (`Task.race(a, b)`): the (len, elements) pair.
					if (emit_variadic_pack_c(access_func, i, status)) continue;
					// A `view string` parameter receives a (ptr, len)
					// nomen_view: a view-typed argument passes through; an
					// owned string expression is borrowed into the pair.
					if (access_func.view_param_indices?.includes(i)) {
						c_view_string_arg(access_func.params[i], status);
						continue;
					}
					const param_type = type_from_value_node(access_func.params[i]);
					if (param_type.name === "string" && is_view_value(access_func.params[i], status)) {
						c_view_key_arg(access_func.params[i], status);
						continue;
					}
					const param_value =
						access_func.params[i].node_type === "value"
							? (access_func.params[i] as ValueNode).value
							: "";
					// A `null` literal arg to a fat `string` parameter: the
					// checker rewrote the arg's type to the param's. Emit the
					// zero pair — a bare `0` is a C type error against the
					// nomen_string param.
					if (
						param_type.name === "string" &&
						!param_type.is_view &&
						!param_type.is_array &&
						access_func.params[i].node_type === "value" &&
						(access_func.params[i] as ValueNode).value === "null"
					) {
						status.code += `(nomen_string){0, 0}`;
						continue;
					}
					// Also treat class_vars as struct/class args — ValueNode types
					// inside monomorphized method bodies may still be unresolved
					// generic param names (e.g. `T` instead of `Animal`).
					// An array argument (`Array<Rec>`) is a pointer, whatever its element.
					const arg_is_struct_or_trait =
						(!param_type.is_array &&
							!!structs_named(status.structs, param_type.name).find((s) => !s.is_simple_type)) ||
						!!status.traits.find((t) => t.name === param_type.name) ||
						!!status.class_vars?.has(param_value);
					// STRUCT_PLAN_3 B4/T2 — a value-struct conformer argument to a
					// `mv Trait` method parameter is boxed at the call site: the
					// callee owns (and frees) a heap instance whose first word is
					// the conformer's vtable. Unrecorded (rodata/borrow) string
					// fields are strdup'd in place first (the box's destroy frees
					// every string field), and the checker stamped the arg
					// mv-owned, so the post-call splice below drops the donor's
					// records without freeing (the box owns the transferred state).
					// A BARE trait param skips this branch: the struct path below
					// passes the caller value's address (the T3 stack-copy
					// convention). A trait-TYPED donor (a handle transfer) also
					// skips it — the existing pointer path is correct.
					{
						const callee_tp = target_method?.params[i + self_offset];
						const callee_move_trait =
							!!callee_tp?.is_moved && !!status.traits.find((t) => t.name === callee_tp.type.name);
						const box_arg_struct =
							callee_move_trait && access_func.params[i].node_type === "value"
								? structs_named(status.structs, param_type.name).find(
										(st) => !st.is_simple_type && !st.is_class && !st.is_generic,
									)
								: undefined;
						const donor_name =
							access_func.params[i].node_type === "value"
								? (access_func.params[i] as ValueNode).value
								: undefined;
						if (box_arg_struct && donor_name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(donor_name)) {
							// Single implementation of "concrete value struct → trait
							// slot" (see trait_box.emit_boxed_value_struct_c).
							emit_boxed_value_struct_c(status, access_func.params[i], box_arg_struct);
							continue;
						}
					}
					// Type erasure: when a class pointer is passed to a
					// type-erased long parameter (e.g. HandleBuffer.store_int
					// takes `long val` but receives a `struct Animal *`),
					// cast to (long). Only applies to class pointers — struct
					// args use the normal &-pass-by-pointer path.
					const arg_is_class =
						!!status.class_vars?.has(param_value) ||
						(!!param_type.name &&
							!!structs_named(status.structs, param_type.name).find((s) => s.is_class));
					const target_param = target_method?.params[i + self_offset];
					const target_param_is_erased =
						arg_is_class &&
						!!target_param &&
						!structs_named(status.structs, target_param.type.name).find((s) => !s.is_simple_type) &&
						!status.traits.find((t) => t.name === target_param.type.name);
					if (target_param_is_erased) {
						if (status.class_vars?.has(param_value) && !status.ref_class_params?.has(param_value)) {
							status.suppress_dereference = true;
						}
						status.code += `(long long)`;
						build_node(access_func.params[i], status);
						status.suppress_dereference = false;
					} else if (arg_is_struct_or_trait) {
						const callee_param_is_ref = access_func.ref_param_indices?.includes(i);
						const param_is_ref_class_param = !!status.ref_class_params?.has(param_value);
						const param_is_ref_param =
							!!status.function_ref_params?.has(param_value) ||
							!!status.class_vars?.has(param_value);
						if (callee_param_is_ref && param_is_ref_class_param) {
							// Forwarding a `ref` class param to another `ref` param:
							// the arg is already a double pointer (`struct T **`),
							// which is exactly what the callee's ref param expects —
							// forward it as-is (no `&`, no dereference).
							status.suppress_dereference = true;
						} else if (!param_is_ref_param) {
							status.code += "&";
						} else if (param_is_ref_class_param) {
							// A `ref` class param is a double pointer (`struct T **`);
							// a struct/trait/class param wants the single pointer, so
							// let build_value_node dereference once (`(*t)`).
						} else {
							status.suppress_dereference = true;
						}
						build_node(access_func.params[i], status);
						status.suppress_dereference = false;
					} else {
						// A scalar `ref T` param receives the caller's storage
						// address (`long *r`) — emit `&` exactly like the free
						// function call path (build_function_call_node). An
						// argument that is itself a `ref` param or a class var
						// (already a pointer) is forwarded as-is; suppress the
						// dereference build_value_node would emit. A fixed-size
						// array passes as itself: it decays to the callee's
						// element pointer (`&a` would be a `T (*)[N]`).
						// A heap-materialized fixed array passes its element
						// pointer (see heap_array_ref_arg).
						const callee_fixed = (target_method ?? trait_default_func)?.params?.[i + self_offset]
							?.type;
						const heap_array_ref =
							access_func.ref_param_indices?.includes(i) ||
							(callee_fixed?.storage_kind === "stack_array" &&
								!callee_fixed.is_view &&
								!callee_fixed.is_array_heap &&
								!callee_fixed.elem)
								? heap_array_ref_arg(access_func.params[i], param_type, status)
								: undefined;
						if (heap_array_ref) {
							// Emitted in place of the argument below.
						} else if (access_func.ref_param_indices?.includes(i)) {
							if (
								access_func.params[i].node_type === "value" &&
								(status.function_ref_params?.has((access_func.params[i] as ValueNode).value) ||
									status.class_vars?.has((access_func.params[i] as ValueNode).value))
							) {
								status.suppress_dereference = true;
							} else if (!is_decaying_array_arg(access_func.params[i], param_type, status)) {
								status.code += "&";
							}
						}
						// D3 transfer: a `mv string` method parameter receives
						// OWNED bytes (the callee frees the pair at its exit). A
						// donor the ownership predicate cannot vouch for — a
						// rodata-backed const/literal alias, a borrow temp, a
						// bare string param — is materialized into an owned copy
						// here; a heap-owned donor passes as-is (its record drops
						// in the move_param walk below).
						const mvp = (target_method ?? trait_default_func)?.params?.[i + self_offset];
						const callee_mv_string = param_is_string_transfer(
							target_method ?? trait_default_func,
							mvp,
						);
						const mv_string_arg_materialize =
							callee_mv_string &&
							access_func.params[i].node_type === "value" &&
							typeof (access_func.params[i] as ValueNode).value === "string" &&
							!string_transfer_donor_owns_heap(status, (access_func.params[i] as ValueNode).value);
						if (heap_array_ref) {
							status.code += heap_array_ref;
						} else {
							if (mv_string_arg_materialize) status.code += `nomen_str_dup(`;
							build_node(access_func.params[i], status);
							if (mv_string_arg_materialize) status.code += `)`;
						}
						status.suppress_dereference = false;
					}
					// A nullable struct/scalar method parameter (`T? p`) takes a
					// companion `unsigned char <p>_has` flag as the very next C
					// parameter (mirrors build_function_call_node's free-call
					// forwarding; the signature declares it in
					// build_struct_node). Forward the caller-side flag: a `null`
					// literal → 0; a bare nullable variable / field access →
					// its `_has` expression; anything else → 1 (assumed
					// non-null).
					if (
						target_param &&
						!target_param.is_self_param &&
						(is_nullable_struct_type(target_param.type, status) ||
							is_nullable_scalar_type(target_param.type, status) ||
							is_nullable_enum_with_data(target_param.type, status))
					) {
						status.code += `, `;
						emit_nullable_arg_flag(access_func.params[i], status);
					}
				}
				// A nullable method RETURN (struct or scalar) adds a hidden
				// `unsigned char *_ret_has` out-parameter. Forward the
				// consumer's pre-allocated flag when one exists; otherwise a
				// disposable compound-literal address (the null-ness is
				// discarded — the consumer treats the result as a value).
				// A row-keyed nested call (`g.at_or_null(i)`) returns the ROW;
				// `target_method` is the leaf mono's (`int?`).
				const method_ret_type = access_func.returns_row
					? access_func.type
					: ((target_method ?? trait_default_func)?.return_type ?? access_func.type);
				if (
					is_nullable_struct_type(method_ret_type, status) ||
					is_nullable_scalar_type(method_ret_type, status) ||
					is_nullable_enum_with_data(method_ret_type, status)
				) {
					const flag_name = status.current_nullable_call_flag;
					// A zero-argument static call (`Console.size()`) has no
					// argument to follow.
					if (!status.code.endsWith("(")) status.code += `, `;
					status.code += flag_name ? `&${flag_name}` : `(unsigned char *)&(unsigned char){0}`;
				}
				status.code += ")";
				if (ncp_tmp) {
					// Close the null-guard ternary (see the wrap open): a null
					// receiver yields the zero pair. The standalone form also
					// closes its own statement expression; the owned-rvalue form
					// leaves that to the wrapper's own close below.
					status.code +=
						ncp_tmp === owned_recv_temp
							? ` : (nomen_string){0, 0})`
							: ` : (nomen_string){0, 0}); })`;
				}
				if (ctor_temp_free) {
					// Close the temp-receiver statement expression: the
					// launch consumed the handles, the instance is dead. A
					// captured result is yielded as the final expression.
					status.code += `; free(${ctor_temp_free});`;
					if (ctor_temp_val) status.code += ` ${ctor_temp_val};`;
					status.code += ` })`;
				}
				if (owned_recv_temp) {
					// Close the owned-string-receiver wrapper: the callee has
					// consumed the receiver's bytes, so reclaim the copy; the
					// captured result (if any) is the yielded value.
					status.code += `; ${status.audit ? "nomen_free_wrap" : "free"}(${owned_recv_temp}.ptr);`;
					if (owned_recv_val) status.code += ` ${owned_recv_val};`;
					status.code += ` })`;
				}
				if (lambda_arg_temps.size > 0) {
					for (const tmp of lambda_arg_temps.values()) {
						status.code += `; ${closure_dispose_arm(tmp)}`;
					}
					if (lambda_ret_tmp) status.code += `; ${lambda_ret_tmp}`;
				}
				if (array_wrap) {
					status.code += array_wrap.suffix;
				}
				if (lambda_arg_temps.size > 0) {
					status.code += `; })`;
				}
				if (arg_wraps) status.code += `; })`;
			}
			// mv parameter handling for method calls: same as
			// build_function_call_node — remove moved class vars / temporaries
			// from scoped_declarations so they won't be double-freed.
			if (access_func.move_param_indices) {
				for (const idx of access_func.move_param_indices) {
					const param = access_func.params[idx];
					if (param?.node_type === "value") {
						const vname = (param as ValueNode).value;
						// D3 transfer: a `mv string` method argument hands the
						// buffer to the callee — it frees the pair at its exit,
						// so the donor's scope-exit free is suppressed (the
						// runtime owns-flag when the donor carries one, else the
						// moved record). A donor the predicate cannot vouch for
						// was materialized into an owned copy at the argument
						// expression above and has nothing to drop. Resolve the
						// type from the declaration (a bare variable reference's
						// ValueNode.type is unset post-monomorphization).
						const decl_hit = find_decl_in_c_scopes(status, vname);
						const tname =
							decl_hit?.frame[decl_hit.index].type?.name ?? (param as ValueNode).type?.name;
						// A heap `Array<T>` donor (a local or an owned `mv` param):
						// clear it at the statement boundary — the move may sit on
						// one branch only, and its null-guarded scope-exit free
						// still reclaims the buffer on the paths that kept it.
						const hit_decl = decl_hit?.frame[decl_hit.index];
						if (
							hit_decl?.type?.storage_kind === "heap_array" &&
							!hit_decl.type.is_ref &&
							status.heap_array_vars?.has(vname)
						) {
							if (!status.pending_mv_owns_sets) status.pending_mv_owns_sets = [];
							status.pending_mv_owns_sets.push(`${c_function_name(vname)} = NULL;`);
							if (!status.c_moved_heap_arrays) status.c_moved_heap_arrays = new Set();
							status.c_moved_heap_arrays.add(vname);
							continue;
						}
						if (tname === "string") {
							const callee_params = string_transfer_callee?.params?.filter((p) => !p.is_self_param);
							if (!param_is_string_transfer(string_transfer_callee, callee_params?.[idx])) {
								continue;
							}
							if (string_transfer_donor_owns_heap(status, vname)) {
								mark_string_donor_moved(status, vname);
							}
							continue;
						}
						// An enum-with-data `mv` arg keeps caller ownership:
						// the mv Buffer/List store_T deep-copies it
						// (`<Enum>_copy`), so auto_free must reclaim the temp.
						if (tname && status.enums.find((e) => e.name === tname && e.has_associated_data))
							continue;
						const decl_struct = decl_hit
							? structs_named(status.structs, tname).find((s) => !s.is_simple_type)
							: undefined;
						const is_value_struct = !!decl_struct && !decl_struct.is_class;
						// An owning `mv` value-struct local handed to a `mv T`
						// parameter (`Tx.commit(mv t)`) carries a runtime moved
						// flag, as in build_function_call_node: a CONDITIONAL move
						// keeps the local's scope-exit destroy live on the path
						// that didn't move it, guarded on the flag.
						const callee_move_param = !!string_transfer_callee?.params?.filter(
							(p) => !p.is_self_param,
						)[idx]?.is_moved;
						const owns_flag = status.c_mv_owns_flags?.get(vname);
						if (
							owns_flag &&
							is_value_struct &&
							callee_move_param &&
							decl_struct?.is_owning === true &&
							!decl_struct.name.startsWith("_Tuple_") &&
							!decl_struct.name.startsWith("_Anon_")
						) {
							const prefix = `${vname}.`;
							for (const key of Array.from(status.heap_string_fields ?? [])) {
								if (key.startsWith(prefix)) status.heap_string_fields!.delete(key);
							}
							(status.pending_mv_owns_sets ??= []).push(`${owns_flag} = 1;`);
							continue;
						}
						// Splice from whichever scope frame holds the declaration —
						// a `mv` inside an if/loop branch must also remove an
						// OUTER-scope variable, or that scope's exit cleanup reclaims
						// the value the callee now owns (double-free).
						// A `mv` struct records the move at run time instead, since
						// the call may sit on one path only.
						const mark_moved =
							decl_hit && is_value_struct && access_func.params[idx].is_moved
								? mark_struct_moved(decl_hit.frame[decl_hit.index], status)
								: undefined;
						if (mark_moved) {
							(status.pending_mv_owns_sets ??= []).push(mark_moved);
						} else if (decl_hit) {
							decl_hit.frame.splice(decl_hit.index, 1);
						}
						// See build_function_call_node: a moved VALUE struct's
						// recorded heap string fields are released here — the
						// callee's store_T deep-copied them, and the splice
						// removes the decl from auto_free's iteration. A
						// TRANSFER arg (move_owned_param_indices — the callee
						// byte-copied the value into a box) keeps its strings:
						// drop the records WITHOUT freeing (the box owns them).
						if (is_value_struct) {
							const prefix = `${vname}.`;
							const transfer = access_func.move_owned_param_indices?.includes(idx) ?? false;
							for (const key of Array.from(status.heap_string_fields ?? [])) {
								if (key.startsWith(prefix)) {
									if (!transfer) {
										if (!status.pending_string_releases) status.pending_string_releases = [];
										status.pending_string_releases.push(
											`free(${c_function_name(vname)}.${key.slice(prefix.length)}.ptr);`,
										);
									}
									status.heap_string_fields!.delete(key);
								}
							}
						}
					}
				}
			}
			break;
		}
	}
}

/**
 * A value's type for member resolution. Inside a monomorphized body a
 * parameter's or local's stamped type can still be the generic one (`Bag`
 * or `Bag<T>`, not the `Bag_int` mono); the current function's substituted
 * parameter type or the recorded declaration is the truth.
 */
function mono_value_type(
	name: string,
	vtype: Type | undefined,
	status: BuildStatus,
): Type | undefined {
	const is_mono = (t: Type) =>
		!!structs_named(status.structs, mono_type_name(t)).find((s) => !s.is_generic);
	if (!vtype?.name || is_mono(vtype)) return vtype;
	if (!structs_named(status.structs, vtype.name).find((s) => s.is_generic)) return vtype;
	const declared =
		status.current_function?.params.find((p) => p.name === name)?.type ??
		status.variable_types?.get(name);
	return declared?.name && is_mono(declared) ? declared : vtype;
}

function resolve_access_field_type(node: AccessNode, status: BuildStatus): Type | undefined {
	if (node.access.node_type !== "access_field") return undefined;
	const field_name = (node.access as AccessFieldNode).name;

	let base_type: Type | undefined;
	if (node.target.node_type === "value") {
		const name = (node.target as ValueNode).value;
		const vtype = mono_value_type(name, (node.target as ValueNode).type, status);
		if (vtype?.name) {
			base_type = vtype;
		} else if (name === "self" && status.current_struct) {
			base_type = new Type(status.current_struct.name);
		} else if (status.variable_types?.has(name)) {
			base_type = status.variable_types.get(name);
		}
	} else if (node.target.node_type === "access") {
		base_type = resolve_access_field_type(node.target as AccessNode, status);
	}

	if (!base_type?.name) return undefined;
	// The monomorphized struct first: its field types are substituted
	// (`Map<string, S>`'s `keys` is `Buffer<string>`, not `Buffer<TK>`).
	const mono_name = mono_type_name(base_type);
	const struct =
		structs_named(status.structs, mono_name).find((s) => !s.is_generic && !s.is_simple_type) ||
		structs_named(status.structs, base_type!.name).find((s) => !s.is_simple_type);
	const field = struct?.fields.find((f) => f.name === field_name);
	return field?.type;
}

// Emit `string.length` as a `.len` field load on the fat nomen_string
// value — O(1), no strlen. When the target is an OWNED heap string
// temporary (e.g. `Json.stringify(...).length`), the caller keeps only the
// length — wrap in a statement-expression that frees the temp's ptr after
// reading `.len`.
function emit_string_length(target: BaseNode, status: BuildStatus) {
	if (is_owned_heap_temp(target, status)) {
		const id = (status.label_counter = (status.label_counter ?? 0) + 1);
		const tmp = `_slen_${id}`;
		status.code += `({ nomen_string ${tmp} = `;
		build_node(target, status);
		status.code += `; long long _slr_${id} = ${tmp}.len; free(${tmp}.ptr); _slr_${id}; })`;
		return;
	}
	status.code += "(";
	build_node(target, status);
	status.code += ").len";
}

/**
 * Resolve the type of an access-chain expression by walking through the
 * monomorphized structs (field types and method return types). Used when a
 * cached node type is stale (a generic type param like "T" that wasn't
 * substituted because it belonged to a nested generic, not the enclosing one).
 */
function resolve_access_type(node: AccessNode, status: BuildStatus): Type | null {
	const inner = node.access;

	if (inner.node_type === "access_func") {
		const access_func = inner as AccessFunctionCallNode;
		let base_type = resolve_receiver_type(node.target, status);
		if (!base_type?.name) return null;
		const mono_name = mono_type_name(base_type);
		const struct =
			structs_named(status.structs, mono_name).find((s) => !s.is_generic) ||
			structs_named(status.structs, base_type!.name).at(0);
		if (!struct) return null;
		const func = struct.functions.find(
			(f) => f.name === access_func.name || f.name === `#${access_func.name}`,
		);
		return func?.return_type || null;
	}

	if (inner.node_type !== "access_field") return null;
	const field_name = (inner as AccessFieldNode).name;
	let base_type = resolve_receiver_type(node.target, status);
	if (!base_type?.name) return null;
	const struct = structs_named(status.structs, base_type!.name).at(0);
	if (!struct) return null;
	const field = struct.fields.find((f) => f.name === field_name);
	return field?.type || null;
}

function resolve_receiver_type(node: BaseNode, status: BuildStatus): Type | null {
	if (node.node_type === "value") {
		const name = (node as ValueNode).value;
		const vtype = (node as ValueNode).type;
		if (vtype?.name && structs_named(status.structs, vtype.name).at(0)) return vtype;
		if (name === "self" && status.current_struct) return new Type(status.current_struct.name);
		return vtype?.name ? vtype : null;
	}
	if (node.node_type === "access") {
		const resolved = resolve_access_type(node as AccessNode, status);
		if (resolved) return resolved;
		return type_from_value_node(node);
	}
	return null;
}

// A C expression for the `to_string` of the heap array `arr` (a
// `struct Array_T*`): each element's string appended at a write cursor.
// A nested array's elements are heap-array pointers, so it recurses.
function heap_array_to_string(arr: string, type: Type, depth: number): string {
	const name = type.name;
	const d = `_${depth}`;
	const elem_c = type.elem ? `struct Array_${name}*` : c_type(name);
	const elem = `((${elem_c}*)((char*)${arr} + sizeof(struct Array_${name})))[_i${d}]`;
	const elem_string = type.elem
		? `({ ${elem_c} _ts_a${d} = ${elem}; ${heap_array_to_string(`_ts_a${d}`, type.elem, depth + 1)}; })`
		: `${name}_to_string(${elem})`;
	return `({ long long _ts_l${d} = ${arr}->length; long long _ts_c${d} = _ts_l${d} * 21 + 1; char* _ts_r${d} = (char*)malloc(_ts_c${d}); long long _ts_n${d} = 0; for (long long _i${d} = 0; _i${d} < _ts_l${d}; _i${d}++) { nomen_string _s${d} = ${elem_string}; if (_ts_n${d} + _s${d}.len + 1 > _ts_c${d}) { while (_ts_c${d} < _ts_n${d} + _s${d}.len + 1) _ts_c${d} *= 2; _ts_r${d} = (char*)realloc(_ts_r${d}, _ts_c${d}); } memcpy(_ts_r${d} + _ts_n${d}, _s${d}.ptr, _s${d}.len); _ts_n${d} += _s${d}.len; free(_s${d}.ptr); } _ts_r${d}[_ts_n${d}] = 0; (nomen_string){ _ts_r${d}, _ts_n${d} }; })`;
}

function note_partial_move_c(node: AccessNode, status: BuildStatus): void {
	const root = (node.target as ValueNode).value;
	const field = (node.access as AccessFieldNode).name;
	const hit =
		find_decl_in_c_scopes(status, root) ?? find_decl_in_c_scopes(status, c_function_name(root));
	if (!hit) return;
	record_partial_move(hit.frame[hit.index], field);
	// The field's heap-string record moves with it (never freed here).
	status.heap_string_fields?.delete(`${root}.${field}`);
}

/** The expression inside any parentheses. */
function strip_groups(node: BaseNode): BaseNode {
	let inner = node;
	while (inner.node_type === "grouped") inner = (inner as GroupedNode).value;
	return inner;
}
