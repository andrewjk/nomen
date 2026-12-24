import {
	box_ctor_direct_call_arg,
	box_ctor_direct_ctor_arg,
} from "../build_common/box_ctor_in_place.ts";
import { has_destroy, struct_needs_auto_destroy } from "../build_common/destroy_analysis.ts";
import emission_label from "../build_common/emission_label.ts";
import { find_enum_for_case } from "../build_common/find_enum.ts";
import { direct_string_fields, owns_strings_uniformly } from "../build_common/has_string_fields.ts";
import mark_tuple_literal_move_owners from "../build_common/mark_tuple_literal_move_owners.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { move_enum_payload_arg } from "../build_common/moved_enum.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import { has_flag_name, is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import { ref_string_slot_plan } from "../build_common/ref_string_slot.ts";
import { scan_ref_string_param_writes } from "../build_common/scan_ref_string_writes.ts";
import { param_is_string_transfer } from "../build_common/string_transfer.ts";
import { transfer_ref_param_field_records } from "../build_common/transfer_ref_param_records.ts";
import { tuple_literal_payload_copies } from "../build_common/tuple_join_copies.ts";
import { is_box_type } from "../check/utils/box.ts";
import { parse_interp_name } from "../check/utils/interp_arg_kinds.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import type AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import DeclarationNode from "../nodes/DeclarationNode.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import ParameterNode from "../nodes/ParameterNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { string_transfer_donor_owns_heap } from "./build_assignment_node.ts";
import { ensure_enum_case_take_c } from "./build_enum_node.ts";
import build_node from "./build_node.ts";
import build_parameter_node from "./build_parameter_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import array_arg_wraps from "./utils/array_arg_wrap.ts";
import array_struct_name from "./utils/array_struct.ts";
import c_function_name from "./utils/c_function_name.ts";
import { find_decl_in_c_scopes, release_payload_donor } from "./utils/c_scope.ts";
import c_type from "./utils/c_type.ts";
import {
	closure_dispose_arm,
	has_null_flag,
	c_return_type,
	materialize_func_value,
	lambda_arg_decl,
	next_lambda_arg_temp,
	next_lambda_ret_temp,
} from "./utils/closure.ts";
import { begin_code_scratch, end_code_scratch } from "./utils/code_scratch.ts";
import is_decaying_array_arg, { heap_array_ref_arg } from "./utils/decaying_array_arg.ts";
import { emit_boxed_value_struct_c, try_emit_boxed_trait_arg_c } from "./utils/trait_box.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import { c_view_string_arg } from "./utils/view_value.ts";

function vn_resolved(v: ValueNode): FunctionNode | undefined {
	return (v as unknown as { resolved_function?: FunctionNode }).resolved_function;
}

/**
 * Compiler-synthesized binding names (receiver-hoist `_recv_N`, destructure
 * `_tuple_dst_N`, call-temp `_param_N`). A "donor" with one of these names is
 * a fresh compiler temp — no user owner, no records to transfer; ownership
 * rows must not fire on it. (Mirrors the aarch64 backend's helper.)
 */
function is_compiler_temp_name(name: string | undefined): boolean {
	return !!name && ["_recv_", "_disc_", "_tuple_dst_", "_param_"].some((p) => name.startsWith(p));
}

export default function build_function_call_node(node: FunctionCallNode, status: BuildStatus) {
	// Shorthand enum-with-args constructor `.case(args)` (rewritten by the
	// checker to `Enum_case` with is_enum_shorthand=true). Lower to the same
	// `Enum_case_init(args)` call that `Enum.case(args)` access calls emit.
	if (node.is_enum_shorthand) {
		// An owned class/trait LOCAL passed to a mv case payload
		// transfers ownership (check records the arg in move_param_indices):
		// splice its declaration out of the scope frames so auto_free won't
		// free the instance the payload now owns (double-free).
		if (node.move_param_indices?.length) {
			for (const idx of node.move_param_indices) {
				const param = node.params[idx];
				if (param?.node_type !== "value") continue;
				// A `string` donor keeps caller ownership: the case ctor
				// STRDUPS a string payload (a string payload is an OWNED copy
				// — build_enum_node), so the original must still be freed at
				// scope exit. Resolve the type from the declaration (a bare
				// variable reference's ValueNode.type is unset
				// post-monomorphization) — mirrors the move_param gate below.
				const decl_hit = find_decl_in_c_scopes(status, (param as ValueNode).value);
				const donor_tname =
					decl_hit?.frame[decl_hit.index].type?.name ?? (param as ValueNode).type?.name;
				if (donor_tname === "string") continue;
				if (move_enum_payload_arg(param, decl_hit?.frame[decl_hit.index].type, status)) continue;
				if (decl_hit) release_payload_donor(decl_hit, status);
			}
		}
		// A TRAIT-typed case payload rides as an owned heap handle, so a
		// concrete value-struct conformer argument is boxed at the case ctor.
		// The enum-payload in-place tranche (PERF_PLAN item 7): a stamped
		// construction's string payload arguments are all direct calls
		// (checker whole-site rule), so the take variant claims their fresh
		// heap buffers as the payloads instead of strdup'ing (see
		// ensure_enum_case_take_c).
		const found_case = find_enum_for_case(node.name, status);
		const found_enum_case = found_case?.enum_node.cases.find(
			(c) => c.name === found_case.case_name,
		);
		const take_case =
			found_enum_case &&
			(node.in_place_payload_indices?.length ?? 0) > 0 &&
			found_enum_case.params.some(
				(p) => p.type?.name === "string" && !p.type.is_view && !p.type.is_array,
			);
		if (take_case && found_case && found_enum_case) {
			ensure_enum_case_take_c(
				found_case.enum_node,
				found_case.enum_node.cases.indexOf(found_enum_case),
				status,
			);
		}
		const case_param_types = found_enum_case?.params ?? [];
		status.code += `${node.name}_init${take_case ? "_take" : ""}(`;
		for (let i = 0; i < node.params.length; i++) {
			if (i > 0) {
				status.code += ", ";
			}
			if (try_emit_boxed_trait_arg_c(status, node.params[i], case_param_types[i]?.type.name)) {
				continue;
			}
			// A tuple literal payload (`.ok([4, "x4"])`): the case ctor takes
			// the tuple as is and the payload frees its strings, so copy the
			// paths the literal doesn't own (the return boundary's rule).
			const copies = tuple_literal_payload_copies(node.params[i], status);
			if (copies.length) {
				const tmp = `_tpl_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
				status.code += `({ struct ${(node.params[i] as FunctionCallNode).name} ${tmp} = `;
				build_node(node.params[i], status);
				status.code += "; ";
				for (const path of copies) {
					status.code += `${tmp}.${path} = nomen_str_dup(${tmp}.${path}); `;
				}
				status.code += `${tmp}; })`;
				continue;
			}
			build_node(node.params[i], status);
		}
		status.code += ")";
		return;
	}

	const is_struct = status.structs.find((s) => s.name === node.name && !s.is_simple_type);

	// STRUCT_PLAN_3 Box elision: `Box<T>(T(...))` builds the wrapped value
	// DIRECTLY into the freshly malloc'd box slot — no hoisted `_param_N`
	// stack temp, no `_init` memcpy of the intermediate. The box's auto-init
	// is inlined at the call site (malloc + field construct); the statement
	// expression yields the box pointer where the `_init` call would have.
	if (is_struct && is_struct.is_class) {
		const inner = box_ctor_direct_ctor_arg(node, status.structs) ?? box_ctor_direct_call_arg(node);
		if (inner) {
			status.code += `({ struct ${node.name} *_box = (struct ${node.name} *)malloc(sizeof(struct ${node.name})); _box->__value = `;
			build_node(inner, status);
			status.code += `; _box; })`;
			return;
		}
	}

	// A call through a func-typed VALUE (a local/param whose slot holds a
	// closure descriptor — CLOSURE.md): load { code, env } and
	// call with the env as the first argument:
	// `((Ret (*)(void *, Ps))v->code)(v->env, args...)`.
	if (node.is_func_param) {
		const func = node.resolved_function;
		// A captured func value inside a lambda body reads from the closure
		// env (CLOSURE.md Phase 2c): the env field holds the descriptor
		// pointer. A nearer param/local shadows the capture.
		const shadowed =
			!!status.current_function?.params.some((p) => p.name === node.name) ||
			!!find_decl_in_c_scopes(status, node.name);
		const callee =
			!shadowed && status.closure_env?.has(node.name)
				? status.closure_env.get(node.name)!
				: c_function_name(node.name);
		// Preferred signature source: the ENCLOSING function's own parameter
		// (same name) — its func-typed signature is substituted with concrete
		// types by monomorphization. The synthesized callee on the call node
		// is cloned but never re-checked, so in a generic body it can still
		// carry `T`; fall back to it, then to the argument types.
		const enclosing_param = status.current_function?.params.find((p) => p.name === node.name);
		// A zero-argument signature has no func_params: it is still the
		// parameter's (empty), not a same-named free function's.
		const sig_params = enclosing_param ? (enclosing_param.func_params ?? []) : func?.params;
		// First NON-EMPTY name wins: an out-less signature may stamp an
		// empty-named return Type, which must read as void.
		const ret_c = c_return_type(
			[enclosing_param?.func_return_type, func?.return_type, node.type].find((t) => !!t?.name),
			status,
		);
		build_func_value_call(func?.return_type, status, (flag) => {
			status.code += `((${ret_c} (*)(void *`;
			if (sig_params?.length) {
				for (const p of sig_params) {
					if (p.is_self_param) continue;
					status.code += ", ";
					build_parameter_node(p, status);
					if (takes_has_flag(p, status)) status.code += ", unsigned char";
				}
			} else {
				// No signature available (rare): derive slot shapes from the args.
				for (const p of node.params) {
					status.code += ", ";
					status.code += c_cast_param_type(p, status);
				}
			}
			if (flag) status.code += `, unsigned char *`;
			status.code += `))${callee}->code)(${callee}->env`;
			const visible_sig = sig_params?.filter((p) => !p.is_self_param);
			for (let i = 0; i < node.params.length; i++) {
				status.code += ", ";
				build_func_value_arg(
					node.params[i],
					visible_sig?.[i],
					!!node.ref_param_indices?.includes(i),
					status,
				);
			}
			if (flag) status.code += `, &${flag}`;
			status.code += `)`;
		});
		release_moved_args(node, status);
		return;
	}

	// A nested-function callee emits under its uniquified label (the checker
	// stamps resolved_function on every resolved call); struct constructors
	// and top-level functions keep their names. An overloaded constructor
	// carries the checker-stamped mangled label for the resolved overload.
	const is_closure_callee = !!(
		node.resolved_function as unknown as { is_closure?: boolean } | undefined
	)?.is_closure;
	const func_name = is_struct
		? (node.mangled_name ?? `${node.name}_init`)
		: c_function_name(emission_label(node.resolved_function ?? node));
	// A DIRECT call to a closure (a declaration-named lambda used under its
	// own name) still prepends the env — a plain NULL in Phase 1.
	// A nullable struct RETURN with no consumer-allocated flag wraps the
	// whole call in a GCC statement-expression mv a throwaway flag temp.
	// The call text builds in a scratch buffer so the wrap is a local
	// splice — the historical `status.code.lastIndexOf(...)` +
	// whole-string rebuild scanned and copied the entire accumulated code
	// per wrapped call (O(code), quadratic in memory).
	// An INLINE capturing lambda argument to a func-typed (borrow)
	// parameter materializes a one-shot HEAP descriptor + env that the
	// callee never disposes (CLOSURE.md) — the call site owns them. Those
	// args build inside `(_nomen_lambda_arg_N = <descriptor>)`, capturing
	// the descriptor into a wrapper-declared temp; after the call the
	// free-if-owned arm reclaims it (capture-free lambdas use static
	// descriptors and need nothing). Constructors are excluded — a class
	// func-typed field OWNS the closure (its #destroy reclaims it), and a
	// value-struct func field cannot hold one (rejected at check time).
	const callee_params = node.resolved_function?.params?.filter((p) => !p.is_self_param);
	const lambda_arg_temps = new Map<number, string>();
	mark_tuple_literal_move_owners(node, status);
	if (!is_struct) {
		for (let i = 0; i < node.params.length; i++) {
			const p = node.params[i];
			if (p.node_type !== "func") continue;
			if (!(p as FunctionNode).captures?.length) continue;
			const cp = callee_params?.[i];
			if (!cp || !(cp.func_params || cp.func_return_type)) continue;
			lambda_arg_temps.set(i, next_lambda_arg_temp(p as FunctionNode));
		}
	}
	// A raw array handed to an `Array<T>` param gets a header temp. Opened
	// before the lambda wrapper so it closes after it (the temps must
	// outlive the whole call).
	const arg_wraps = !is_struct ? array_arg_wraps(node.params, callee_params, status) : undefined;
	if (arg_wraps) status.code += arg_wraps.prefix;
	if (lambda_arg_temps.size > 0) {
		status.code += `({ `;
		for (const tmp of lambda_arg_temps.values()) {
			status.code += lambda_arg_decl(tmp, status);
		}
	}
	const lambda_ret_c = lambda_arg_temps.size > 0 ? c_return_type(node.type, status) : undefined;
	const lambda_ret_tmp =
		lambda_ret_c && lambda_ret_c !== "void" ? next_lambda_ret_temp() : undefined;
	if (lambda_ret_tmp) {
		status.code += `${lambda_ret_c} ${lambda_ret_tmp} = `;
	}
	const wrap_nullable_call =
		(is_nullable_struct_type(node.type, status) || is_nullable_scalar_type(node.type, status)) &&
		!status.current_nullable_call_flag;
	const saved_call = wrap_nullable_call ? begin_code_scratch(status) : undefined;
	let wrap_tmp: number | undefined;
	// A `ref string` argument: the callee may ASSIGN through the pointer
	// (`target = ...` inside a `ref T target` body), displacing the caller
	// slot's current pair. The callee sees only `nomen_string *` and cannot
	// know that pair's ownership — the caller does. Slots whose ownership
	// the caller can vouch for get the old pair captured here (before the
	// call text — the callee may read the target first) and freed after it,
	// inside one GNU statement-expression so the temporaries' scope covers
	// both sides and the call's value (if any) is forwarded out of it.
	// Slots that cannot be vouched for (a borrowed local, a nested chain)
	// keep the status quo. Skipped when another call-level wrapper hosts
	// the expression (lambda-arg descriptors, the nullable-result splice) —
	// sound: the displaced pair then leaks, exactly as before.
	interface RefStringReclaim {
		temp: string;
		lvalue: string;
	}
	const ref_string_reclaims: RefStringReclaim[] = [];
	if (!wrap_nullable_call && lambda_arg_temps.size === 0) {
		for (const ri of node.ref_param_indices ?? []) {
			const arg = node.params[ri];
			if (!arg) continue;
			const arg_type = type_from_value_node(arg);
			if (
				arg_type?.name !== "string" ||
				arg_type.is_view ||
				arg_type.is_array ||
				arg_type.is_nullable
			) {
				continue;
			}
			const slot_plan = ref_string_slot_plan(arg, status, true);
			if (slot_plan?.kind === "owned_local" || slot_plan?.kind === "owned_field") {
				const id = (status.label_counter = (status.label_counter ?? 0) + 1);
				ref_string_reclaims.push({
					temp: `_ref_old_${id}`,
					lvalue: slot_plan.kind === "owned_local" ? slot_plan.name : slot_plan.access,
				});
			} else if (slot_plan?.kind === "adopting_local") {
				// The slot held borrowed bytes — nothing to free. A callee
				// assignment makes the variable a full owner: clear the borrow
				// record and re-register the declaration so the scope-exit
				// auto_free releases the NEW value.
				//
				// Only a DEFINITE wholesale store qualifies
				// (scan_ref_string_param_writes): a may-store callee that
				// skips its store leaves the borrowed pair in the slot, and
				// the re-registered scope-exit free would then reclaim foreign
				// bytes (the audit run's stale-free). A may-store keeps the
				// status quo — if it does store, the new value leaks (bounded,
				// never an invalid free).
				const callee = (node as unknown as { resolved_function?: FunctionNode }).resolved_function;
				const callee_param = callee?.params?.filter((p) => !p.is_self_param)[ri];
				const definite_store =
					!!callee && !!callee_param && scan_ref_string_param_writes(callee).has(callee_param.name);
				if (definite_store && status.string_borrow_vars?.delete(slot_plan.name)) {
					if (
						!find_decl_in_c_scopes(status, slot_plan.name) &&
						!status.function_ref_params?.has(slot_plan.name)
					) {
						const type = status.variable_types?.get(slot_plan.name);
						if (type?.name === "string") {
							status.scoped_declarations.push(
								new DeclarationNode(arg.start, "private", "var", slot_plan.name, type),
							);
						}
					}
				}
			}
		}
	}
	let ref_string_reclaim_ret: string | undefined;
	if (ref_string_reclaims.length > 0) {
		const ret_c = c_return_type(node.type, status);
		ref_string_reclaim_ret = ret_c && ret_c !== "void" ? next_lambda_ret_temp() : undefined;
		status.code += `({ `;
		for (const r of ref_string_reclaims) {
			status.code += `nomen_string ${r.temp} = ${r.lvalue}; `;
		}
		if (ref_string_reclaim_ret) status.code += `${ret_c} ${ref_string_reclaim_ret} = `;
	}
	status.code += `${func_name}(${is_closure_callee ? "NULL" : ""}`;
	if (is_closure_callee && node.params.length > 0) status.code += ", ";

	const variadic_idx = node.variadic_param_name
		? node.params.findIndex((p) => p.node_type === "array")
		: -1;

	// A DEFERRED generic-body constructor (`Map<TK, TV>()` inside Map.copy)
	// resolves at monomorphization against the VARIADIC custom #init without
	// the checker's variadic stamping (check_function_call never re-ran on
	// the mono clone). Two shapes: the bundled array literal with no
	// variadic_param_name (stamp it so the arg loop marshals (len, bundle)),
	// and the bare zero-arg form (emit the empty bundle here).
	if (!node.variadic_param_name) {
		const resolved =
			node.resolved_function ??
			(is_struct
				? status.structs
						.find((s) => s.name === node.name)
						?.functions.find((f) => f.name === "#init")
				: undefined);
		const variadic_param = resolved?.params?.find((p) => p.is_variadic);
		if (resolved && variadic_param) {
			if (node.params.length === 1 && node.params[0].node_type === "array") {
				node.variadic_param_name = variadic_param.name;
			} else if (
				node.params.length === 0 &&
				resolved.params.filter((p) => !p.is_self_param && !p.is_variadic).length === 0
			) {
				const elem_c = c_type(mono_type_name(variadic_param.type));
				status.code += `0, (${elem_c}[]){ }`;
			}
		}
	}

	for (let i = 0; i < node.params.length; i++) {
		if (i > 0) {
			status.code += ", ";
		}
		const wrapped_arg = arg_wraps?.args.get(i);
		if (wrapped_arg) {
			status.code += wrapped_arg;
			continue;
		}

		// Writer-form interpolation (PERF_PLAN items 10/8 remainder): a
		// kind-suffixed helper call's numeric arguments pass RAW — the
		// checker already stripped their `.to_string()` wraps, and the mixed
		// helper's parameter type (long long / unsigned long long / double)
		// does the promotion the wrap's cast used to do. The name suffix is
		// the kind source (the helper's synthesized params carry no types).
		if (i > 0 && node.name.startsWith("_string_interpolate_")) {
			const kinds = parse_interp_name(node.name).kinds;
			const kind = kinds?.[i - 1];
			if (kind && kind !== "s") {
				const cast =
					kind === "i" ? "(long long)(" : kind === "u" ? "(unsigned long long)(" : "(double)(";
				status.code += `${cast}`;
				build_node(node.params[i], status);
				status.code += `)`;
				continue;
			}
		}

		if (
			i === variadic_idx &&
			node.params[i].node_type === "array" &&
			status.traits.some((t) => t.name === (node.params[i] as ArrayValuesNode).type?.name)
		) {
			emit_trait_pack_c(node, node.params[i] as ArrayValuesNode, i, status);
			continue;
		}
		if (i === variadic_idx && node.params[i].node_type === "array") {
			emit_value_pack_c(node.params[i] as ArrayValuesNode, status);
			continue;
		}

		let param_type = type_from_value_node(node.params[i]);
		// A constructor call deferred in a generic body (`Bag<T>(List<T>())`,
		// cloned into a mono method that is never re-checked) carries no type:
		// its (already specialized) name is the struct it builds.
		if (!param_type.name && node.params[i].node_type === "func_call") {
			const ctor_name = (node.params[i] as FunctionCallNode).name;
			if (status.structs.find((s) => s.name === ctor_name && !s.is_generic && !s.is_class)) {
				param_type = new Type(ctor_name);
			}
		}

		// STRUCT_PLAN_3 B4/T2 — a value-struct conformer argument to a
		// `mv Trait` parameter is boxed at the call site: the callee owns
		// (and frees) a heap instance whose first word is the conformer's
		// vtable. Unrecorded (rodata/borrow) string fields are strdup'd IN
		// PLACE first — the box's destroy frees every string field — and the
		// checker stamped the arg mv-owned (move_owned_param_indices), so
		// the donor's records drop below without freeing (the box owns the
		// transferred state). A BARE trait param skips this branch: the T3
		// stack-copy convention passes the caller value's address directly.
		{
			const callee_param = callee_params?.[i];
			const callee_param_is_moved_trait =
				!!callee_param &&
				!!callee_param.is_moved &&
				!!status.traits.find((t) => t.name === callee_param.type.name) &&
				!callee_param.type.is_array;
			const arg_struct =
				callee_param_is_moved_trait && node.params[i].node_type === "value"
					? status.structs.find(
							(st) =>
								st.name === mono_type_name(param_type) &&
								!st.is_simple_type &&
								!st.is_class &&
								!st.is_generic,
						)
					: undefined;
			if (callee_param_is_moved_trait && arg_struct) {
				const arg_name = (node.params[i] as ValueNode).value;
				// A mv struct's direct string fields are uniformly heap;
				// the mv transfers them to the box (strdup'ing would orphan
				// the donor's copy — LEAK). Mirrors the C declaration boxing.
				const strdup_string_fields =
					!owns_strings_uniformly(arg_struct) &&
					!arg_struct.functions.some((f) => f.name === "#destroy") &&
					struct_needs_auto_destroy(arg_struct, status);
				const string_fields = strdup_string_fields ? direct_string_fields(arg_struct) : [];
				if (arg_name && /^[A-Za-z_][A-Za-z0-9_]*$/.test(arg_name)) {
					const recorded = new Set<string>();
					for (const key of status.heap_string_fields ?? []) {
						if (key.startsWith(`${arg_name}.`)) {
							recorded.add(key.slice(arg_name.length + 1));
						}
					}
					const unrecorded = string_fields.filter((f) => !recorded.has(f.name));
					const saved_arg = begin_code_scratch(status);
					status.code += `(void *)&`;
					status.suppress_dereference = true;
					build_node(node.params[i], status);
					status.suppress_dereference = false;
					const addr_text = end_code_scratch(status, saved_arg);
					status.code += `(void *)({ struct ${arg_struct.name} *_src = (struct ${arg_struct.name} *)${addr_text}; `;
					for (const f of unrecorded) {
						status.code += `_src->${f.name} = nomen_str_dup(_src->${f.name}); `;
					}
					status.code += `struct ${arg_struct.name} *_box = (struct ${arg_struct.name} *)malloc(sizeof(struct ${arg_struct.name})); `;
					status.code += `*_box = *_src; `;
					status.code += `(void *)_box; })`;
					continue;
				}
			}
		}

		// TRANSFER arg (a `mv T` parameter of a pass-by-value mv
		// struct — move_owned_param_indices): the callee's seeded records
		// free EVERY direct string field at its exit, so unrecorded
		// (rodata/borrow) fields must be strdup'd IN PLACE before the call —
		// a freed static literal is a crash. The statement-expression
		// normalizes the donor and yields its address; recorded (heap)
		// fields transfer raw.
		// B1 full cutover: a `mv T` PARAMETER of a declared-mv struct
		// takes the same row even when the check-side stamp is absent (its
		// pbv gate excludes mv types) — and post-B1-flip the callee's
		// teardown frees the fields UNCONDITIONALLY, so the normalization is
		// load-bearing for mv donors. A NAMED donor only: a fresh
		// construction temp has no owner and no records — the callee
		// byte-copies it and the temp dies; strdup'ing its fields in place
		// would hand the copy to a corpse.
		const callee_param_moved = !!callee_params?.filter((p) => !p.is_self_param)[i]?.is_moved;
		const donor_name =
			node.params[i].node_type === "value" ? (node.params[i] as ValueNode).value : "";
		const donor_is_named =
			!!donor_name &&
			!is_compiler_temp_name(donor_name) &&
			[status.scoped_declarations, ...(status.c_scope_stack ?? [])].some((frame) =>
				frame.some((d) => d.name === donor_name),
			);
		// A hoisted tuple literal (`take([2, "b"])`) is the exception: its
		// literal string elements are rodata the callee would free. Not for
		// a constructor, which stores the tuple as it is.
		const donor_is_tuple_temp =
			!!donor_name &&
			!status.structs.some((s) => s.name === node.name) &&
			is_compiler_temp_name(donor_name) &&
			[status.scoped_declarations, ...(status.c_scope_stack ?? [])].some((frame) =>
				frame.some((d) => d.name === donor_name && !!d.type?.name?.startsWith("_Tuple_")),
			);
		const transfer_row =
			node.move_owned_param_indices?.includes(i) ||
			(callee_param_moved && (donor_is_named || donor_is_tuple_temp));
		if (transfer_row && node.params[i].node_type === "value") {
			const transfer_struct = status.structs.find(
				(st) =>
					st.name === mono_type_name(param_type) &&
					!st.is_simple_type &&
					!st.is_class &&
					!st.is_generic,
			);
			const transfer_var = (node.params[i] as ValueNode).value;
			if (
				transfer_struct &&
				direct_string_fields(transfer_struct).length > 0 &&
				transfer_var &&
				// STRUCT_PLAN_3 B1 cutover: an OWNING donor's string fields
				// are uniformly heap (the ctor strdup'd the seed, every store
				// strdups) — the bytes transfer raw and the callee's
				// unconditional teardown frees them; a strdup here would
				// orphan the donor's copy. A NON-mv donor keeps the
				// normalization: its unrecorded fields may hold rodata the
				// B1 unconditional teardown would free.
				!owns_strings_uniformly(transfer_struct)
			) {
				const recorded = new Set<string>();
				for (const key of status.heap_string_fields ?? []) {
					if (key.startsWith(`${transfer_var}.`)) {
						recorded.add(key.slice(transfer_var.length + 1));
					}
				}
				const unrecorded = direct_string_fields(transfer_struct).filter(
					(f) => !recorded.has(f.name),
				);
				if (unrecorded.length > 0) {
					const saved_arg = begin_code_scratch(status);
					status.code += `(void *)&`;
					status.suppress_dereference = true;
					build_node(node.params[i], status);
					status.suppress_dereference = false;
					const addr_text = end_code_scratch(status, saved_arg);
					status.code += `(void *)({ struct ${transfer_struct.name} *_t = (struct ${transfer_struct.name} *)${addr_text}; `;
					for (const f of unrecorded) {
						status.code += `_t->${f.name} = nomen_str_dup(_t->${f.name}); `;
					}
					status.code += `(void *)_t; })`;
					continue;
				}
			}
		}

		// A `null` literal arg to a nullable struct value parameter
		// (`use(null)` where `use` takes `T? p`): emit a zero'd compound
		// literal of the param's struct type (so `&(struct T){0}` is valid C)
		// and `0` for the companion flag. A `null` arg to a nullable SCALAR
		// parameter (`int? p`) is just `0, 0` (value 0, flag 0). Skip the
		// rest of the per-arg machinery — the flag-forwarding step below
		// would otherwise try to take `&0` (invalid).
		if (
			node.nullable_param_indices?.includes(i) &&
			node.params[i].node_type === "value" &&
			(node.params[i] as ValueNode).value === "null"
		) {
			// The checker rewrites a null literal arg's type to the param's
			// type for struct/string params; scalar params keep the bare
			// "null" type — consult the CALLEE param type for the shape.
			const callee_null_param_type = callee_params?.[i]?.type ?? param_type;
			if (is_nullable_scalar_type(callee_null_param_type, status)) {
				status.code += `0, 0`;
			} else {
				// Use the MONOMORPHIZED struct tag (a generic nullable field
				// `List<int>?` must emit `struct List_int`, not the incomplete
				// bare `struct List`).
				status.code += `(void *)&(struct ${mono_type_name(callee_null_param_type)}){0}, 0`;
			}
			continue;
		}

		// A `null` literal arg to a fat `string` parameter (`Holder(null)`
		// where the field is `string?`): the checker rewrote the arg's type
		// to the param's, so this is recognized here. The param is a
		// nomen_string struct — a bare `0` is a C type error — so emit the
		// zero pair (NULL ptr, len 0).
		if (
			param_type.name === "string" &&
			!param_type.is_view &&
			!param_type.is_array &&
			node.params[i].node_type === "value" &&
			(node.params[i] as ValueNode).value === "null"
		) {
			status.code += `(nomen_string){0, 0}`;
			continue;
		}

		// An `Array<T>` argument that is a heap `struct Array_<T>*` value (a
		// `heap_array_vars` local or another `Array<T>` param — the type carries
		// `is_array_heap`) must be forwarded directly: `ref` Array<T> params
		// want the pointer for in-place `.set` mutation, not its address. Raw
		// `T[]`/`T[N]` args (plain `is_array`) and array-literal VALUES are left
		// to the generic arg path below — they are stack arrays, not heap struct
		// pointers. Struct-constructor calls are excluded too (their array
		// fields store elements inline). `array_struct_name` is the shared,
		// flag-based gate (a compile-time `length` on a heap Array<T> — e.g.
		// from a `[ ... ]` initializer — no longer disqualifies it).
		const arg_arr_struct =
			!is_struct && param_type.is_array && !param_type.is_view
				? array_struct_name(param_type, status)
				: undefined;
		if (arg_arr_struct) {
			// Already a heap `struct Array_<T>*` pointer — forward as-is,
			// unless the callee takes a fixed-size `T[N]` (a `T *` to the
			// elements: `Big(Array.with(7, 100))` filling an `int[100]`
			// field), which needs the element address past the header.
			const fixed_param = callee_params?.filter((p) => !p.is_self_param)[i]?.type;
			const to_fixed =
				!!fixed_param &&
				fixed_param.storage_kind === "stack_array" &&
				!fixed_param.is_view &&
				!fixed_param.is_array_heap &&
				!fixed_param.elem &&
				!fixed_param.is_nullable &&
				!param_type.elem;
			if (to_fixed) status.code += `(void *)((char *)(`;
			if (node.params[i].node_type === "value") {
				status.suppress_dereference = true;
			}
			build_node(node.params[i], status);
			status.suppress_dereference = false;
			if (to_fixed) status.code += `) + sizeof(struct ${arg_arr_struct}))`;
			continue;
		}

		// A `view string` parameter receives a (ptr, len) nomen_view: a
		// view-typed argument passes through; an owned string expression is
		// wrapped with its strlen (implicit owned→view borrow — the caller
		// keeps ownership).
		if (node.view_param_indices?.includes(i)) {
			c_view_string_arg(node.params[i], status);
			continue;
		}

		const is_ref_param = node.ref_param_indices?.includes(i);
		// A heap-materialized fixed array passed to a `T[N]` / `ref T[N]`
		// parameter (both `T *`) passes its element pointer.
		// A struct constructor's parameters are its `#init`'s (the implicit
		// field-order init included).
		const fixed_params =
			callee_params ??
			(is_struct ? is_struct.functions.find((f) => f.name === "#init")?.params : undefined);
		const callee_fixed = fixed_params?.filter((p) => !p.is_self_param)[i]?.type;
		if (
			!node.nullable_param_indices?.includes(i) &&
			callee_fixed?.storage_kind === "stack_array" &&
			!callee_fixed.is_view &&
			!callee_fixed.is_array_heap &&
			!callee_fixed.elem
		) {
			const heap_elems = heap_array_ref_arg(node.params[i], param_type, status);
			if (heap_elems) {
				status.code += heap_elems;
				continue;
			}
			// A `ref T[N]` parameter forwarded by value is already the element
			// pointer: suppress build_value_node's ref-param `*`.
			const arg = node.params[i];
			if (
				!is_ref_param &&
				arg.node_type === "value" &&
				status.function_ref_params?.has(c_function_name((arg as ValueNode).value)) &&
				is_decaying_array_arg(arg, param_type, status)
			) {
				status.suppress_dereference = true;
				build_node(arg, status);
				status.suppress_dereference = false;
				continue;
			}
		}
		// A `ref` fixed-size array argument passes the array itself — it
		// decays to the element pointer the callee's `T *` parameter takes
		// (`&a` would be a `T (*)[N]`). A forwarded array param is already
		// that pointer: suppress build_value_node's ref-param `*`.
		if (
			is_ref_param &&
			!node.nullable_param_indices?.includes(i) &&
			is_decaying_array_arg(node.params[i], param_type, status)
		) {
			status.suppress_dereference = node.params[i].node_type === "value";
			build_node(node.params[i], status);
			status.suppress_dereference = false;
			continue;
		}
		// A trait-typed REF param receives the trait-OBJECT pointer (the
		// address of a cell whose first word is the vtable). For a
		// CLASS-backed conformer the object IS the instance — its first word
		// is the vtable — so pass the instance value, never the caller
		// slot's address (which would make the callee read the local
		// variable's storage as a vtable).
		if (is_ref_param) {
			const callee_params = node.resolved_function?.params?.filter((p) => !p.is_self_param);
			const callee_param_type = callee_params?.[i]?.type;
			const callee_param_is_trait =
				!!callee_param_type && !!status.traits.find((t) => t.name === callee_param_type.name);
			const arg_type = type_from_value_node(node.params[i]);
			const arg_is_class_backed = !!status.structs.find(
				(s) => s.name === arg_type.name && s.is_class,
			);
			if (callee_param_is_trait && arg_is_class_backed) {
				status.suppress_dereference = true;
				build_node(node.params[i], status);
				status.suppress_dereference = false;
				continue;
			}
			// A VALUE-struct conformer has no boxed-handle slot: its storage
			// is itself a trait object (`_vt` at offset 0), so hand the
			// callee's `void **` a one-call slot holding its address. Calls
			// through the param mutate the caller's struct in place.
			const arg_value_struct =
				callee_param_is_trait && arg_type && !arg_type.is_nullable
					? status.structs.find((s) => s.name === mono_type_name(arg_type) && !s.is_class)
					: undefined;
			if (arg_value_struct) {
				const arg = node.params[i];
				const already_ptr =
					arg.node_type === "value" &&
					!!status.function_ref_params?.has(c_function_name((arg as ValueNode).value));
				status.code += `&(void *){ (void *)${already_ptr ? "" : "&"}`;
				status.suppress_dereference = true;
				build_node(node.params[i], status);
				status.suppress_dereference = false;
				status.code += ` }`;
				continue;
			}
		}
		// Class-typed arguments are already pointers (the pointer IS the
		// value). They must NOT be passed by address — `&h1->content` would
		// produce a `struct Box**` instead of the intended `struct Box*`.
		const param_is_class = !!status.structs.find((s) => s.name === param_type.name && s.is_class);
		// A `ref` class param is a double pointer: pass the address of the
		// caller's pointer slot so the callee can reassign it (write-back).
		if (is_ref_param && param_is_class) {
			const arg = node.params[i];
			if (arg.node_type === "value" && status.ref_class_params?.has((arg as ValueNode).value)) {
				// Caller's arg is itself a ref class param (already `T **`);
				// forward as-is without re-taking its address.
				status.suppress_dereference = true;
				build_node(arg, status);
				status.suppress_dereference = false;
				continue;
			}
			status.code += `&`;
			status.suppress_dereference = true;
			build_node(arg, status);
			status.suppress_dereference = false;
			continue;
		}
		// A `ref` TRAIT param is a pointer to the caller's boxed-handle slot
		// (`void **` — a trait local stores a heap handle): pass the address
		// of the caller's slot so the callee can box a new conformer and swap
		// the handle. An arg that is itself a ref trait param already IS the
		// slot pointer — forward as-is.
		if (is_ref_param && !!status.traits.find((t) => t.name === param_type.name)) {
			const arg = node.params[i];
			if (arg.node_type === "value" && status.ref_trait_params?.has((arg as ValueNode).value)) {
				status.suppress_dereference = true;
				build_node(arg, status);
				status.suppress_dereference = false;
				continue;
			}
			status.code += `&`;
			status.suppress_dereference = true;
			build_node(arg, status);
			status.suppress_dereference = false;
			continue;
		}
		// A `ref` trait param's VALUE use is `*name` — the boxed handle, which
		// is exactly what a bare trait param receives. No prefix, no
		// suppression: build_node's function_ref_params `*` deref is right.
		if (
			!is_ref_param &&
			!!status.traits.find((t) => t.name === param_type.name) &&
			node.params[i].node_type === "value" &&
			status.ref_trait_params?.has((node.params[i] as ValueNode).value)
		) {
			build_node(node.params[i], status);
			continue;
		}
		// OWNED value-struct parameter (pass-by-value): materialize a
		// normalized heap shell at the call boundary — struct-copy the
		// argument, strdup its string fields — and pass the shell's address.
		// The callee owns the shell: its seeded param records free the
		// fields at the callee's scope exit, then the shell itself. The
		// statement-expression keeps argument evaluation order (the
		// materialization runs where the argument would have) and the shell
		// lives to the end of the full expression, covering the call.
		// The struct resolves through the type args — a generic call site
		// carries `Box` + [string], and only the mono `Box_string` has the
		// substituted (string) field layout the strdup loop needs.
		const arg_struct = status.structs.find(
			(st) =>
				st.name === mono_type_name(param_type) &&
				!st.is_simple_type &&
				!st.is_class &&
				!st.is_generic,
		);
		if (
			node.owned_value_param_indices?.includes(i) &&
			!param_is_class &&
			arg_struct &&
			!(arg_struct.traits ?? []).length &&
			direct_string_fields(arg_struct).length > 0 &&
			status.normalized_struct_returners?.has(func_name) &&
			!status.func_address_taken?.has(func_name)
		) {
			const struct_name = arg_struct.name;
			const fields = direct_string_fields(arg_struct);
			const saved_arg = begin_code_scratch(status);
			status.code += `(void *)&`;
			status.suppress_dereference = true;
			build_node(node.params[i], status);
			status.suppress_dereference = false;
			const addr_text = end_code_scratch(status, saved_arg);
			status.code += `(void *)({ struct ${struct_name} *_src = (struct ${struct_name} *)${addr_text}; `;
			status.code += `struct ${struct_name} *_own = (struct ${struct_name} *)malloc(sizeof(struct ${struct_name})); `;
			status.code += `*_own = *_src; `;
			for (const field of fields) {
				status.code += `_own->${field.name} = nomen_str_dup(_own->${field.name}); `;
			}
			status.code += `_own; })`;
			continue;
		}
		// A heap `Array<T>` param (a ctor's `Array<Leaf>` field) is the buffer
		// pointer itself; its type name keys the ELEMENT struct.
		const wants_address =
			(!param_is_class &&
				param_type.storage_kind !== "heap_array" &&
				callee_params?.[i]?.type.storage_kind !== "heap_array" &&
				!!status.structs.find((s) => s.name === param_type.name && !s.is_simple_type)) ||
			!!status.traits.find((t) => t.name === param_type.name) ||
			is_ref_param;
		if (wants_address) {
			// If the argument is itself a ref/var param or a class variable
			// (already a pointer), don't emit `&*x` — `x` (or its current
			// pointer value) is the correct address.
			if (
				node.params[i].node_type === "value" &&
				(status.function_ref_params?.has((node.params[i] as ValueNode).value) ||
					status.class_vars?.has((node.params[i] as ValueNode).value))
			) {
				// pass through; build_value_node would print `*x`, so suppress it
				status.suppress_dereference = true;
			} else if (is_ref_param) {
				status.code += `&`;
			} else if (node.params[i].node_type === "func_call") {
				// A call result is an rvalue (no address): build it into a
				// compound literal, which lives to the end of the enclosing
				// block. (Checked calls hoist such arguments into `_param_N`
				// temps; this covers the deferred generic-body case.)
				status.code += `(void *)(struct ${mono_type_name(param_type)}[1]){ `;
				build_node(node.params[i], status);
				status.code += ` }`;
				continue;
			} else {
				status.code += `(void *)&`;
			}
		} else if (param_is_class) {
			// Class-typed arg: the value is already a pointer. Suppress the
			// `*` deref that build_value_node would add for ref params — unless
			// the arg is itself a `ref` class param (a double pointer `T **`),
			// whose single-pointer callee param needs one deref (`(*t)`).
			if (!(
				node.params[i].node_type === "value" &&
				status.ref_class_params?.has((node.params[i] as ValueNode).value)
			)) {
				status.suppress_dereference = true;
			}
		}

		// A func-typed parameter receives a closure DESCRIPTOR
		// (CLOSURE.md): a bare function-name argument materializes
		// its (thunk-backed) descriptor — a lambda arg already arrives as a
		// descriptor through build_node's func case.
		const callee_param = callee_params?.[i];
		const callee_param_is_func =
			!!(callee_param && (callee_param.func_params || callee_param.func_return_type)) ||
			(!callee_params && param_type.name === "func");
		if (
			callee_param_is_func &&
			node.params[i].node_type === "value" &&
			vn_resolved(node.params[i] as ValueNode) !== undefined
		) {
			const desc = materialize_func_value(vn_resolved(node.params[i] as ValueNode)!, status);
			status.code += desc;
			continue;
		}

		const lambda_tmp = lambda_arg_temps.get(i);
		if (lambda_tmp) status.code += `(${lambda_tmp} = `;
		// D3 transfer: a `mv string` parameter receives OWNED bytes — the
		// callee frees the pair at its exit. A donor the ownership predicate
		// cannot vouch for — a rodata-backed const/literal alias, a borrow
		// temp, a bare string param — is materialized into an owned copy
		// here (a heap-owned donor passes as-is and its record drops in the
		// move_param walk below).
		const callee_mv_string = param_is_string_transfer(node.resolved_function, callee_param);
		const mv_string_arg_materialize =
			callee_mv_string &&
			!lambda_tmp &&
			node.params[i].node_type === "value" &&
			typeof (node.params[i] as ValueNode).value === "string" &&
			!string_transfer_donor_owns_heap(status, (node.params[i] as ValueNode).value);
		if (mv_string_arg_materialize) status.code += `nomen_str_dup(`;
		build_node(node.params[i], status);
		if (mv_string_arg_materialize) status.code += `)`;
		if (lambda_tmp) status.code += `)`;
		status.suppress_dereference = false;

		// If this argument corresponds to a nullable struct value parameter
		// (`T? p`), the callee takes a companion `unsigned char <name>_has`
		// flag as the very next C parameter (see build_function_node). Forward
		// the caller-side flag: a `null` literal → 0; a bare variable /
		// field-access arg → its built `_has` expression; any other
		// expression → 1 (assumed non-null).
		if (node.nullable_param_indices?.includes(i)) {
			status.code += `, `;
			emit_nullable_arg_flag(node.params[i], status);
		}
	}

	// A nullable RETURN type (struct or scalar) adds a hidden
	// `unsigned char *_ret_has` out-parameter as the LAST callee parameter.
	// Forward `&<flag>` so the callee can write null-ness back. The flag name
	// comes from `status.current_nullable_call_flag` when a consumer has
	// pre-allocated storage (e.g. a `var T? x = f()` declaration uses its own
	// `_has` flag); otherwise the call is wrapped in a GCC statement-expression
	// that synthesises a throwaway flag temp.
	if (is_nullable_struct_type(node.type, status) || is_nullable_scalar_type(node.type, status)) {
		const flag_name = status.current_nullable_call_flag;
		// A zero-argument call has no comma to extend — append the flag
		// directly inside the parens.
		const arg_list_empty = node.params.length === 0 && !is_closure_callee;
		if (flag_name) {
			status.code += `${arg_list_empty ? "" : ", "}&${flag_name}`;
		} else {
			// The wrap decision was made before the call text started (see
			// wrap_nullable_call above): the flag temp is forwarded inside
			// the scratch-built call, and the statement-expression wrapper
			// is spliced on after the scratch is restored (below). The
			// temp's `_has` value is discarded — this path is for consumers
			// that treat the call result as a non-null value.
			wrap_tmp = ns_default_counter++;
			status.code += `${arg_list_empty ? "" : ", "}&_nsd_${wrap_tmp}`;
		}
	}

	status.code += ")";

	if (wrap_tmp !== undefined) {
		const call_text = end_code_scratch(status, saved_call!);
		// The call's own closing paren is inside the scratch (appended after
		// the `_ret_has` argument), so the statement-expression wrapper is
		// self-contained and yields the call's value.
		status.code += `({ unsigned char _nsd_${wrap_tmp} = 0; ${call_text}; })`;
	}

	// `ref` value-struct params: the callee's string-field stores write
	// through to the caller's argument — transfer the callee's
	// definitely-executed stores onto the caller's records so its scope exit
	// frees them (the callee's own records die at return).
	{
		const callee = (node as unknown as { resolved_function?: FunctionNode }).resolved_function;
		if (callee && !callee.params?.some((p) => p.is_self_param)) {
			transfer_ref_param_field_records(callee, node.params, status, (name) => {
				return (
					!!find_decl_in_c_scopes(status, name) &&
					!status.function_ref_params?.has(name) &&
					!status.ref_class_params?.has(name) &&
					!status.class_vars?.has(name)
				);
			});
		}
	}

	if (node.name.startsWith("_string_interpolate_")) {
		status.interpolate_string_counts.add(node.params.length - 1);
		// A kind-suffixed name (writer-form numeric arguments) collects its
		// FULL name — the mix helper is emitted per-TU (see
		// build_root_node's runtime section).
		if (parse_interp_name(node.name).kinds) status.interpolate_mixed.add(node.name);
	}

	if (node.swap_params?.size) {
		for (const [idx, swap_expr] of node.swap_params) {
			const source = node.params[idx];
			if (!source) continue;
			status.code += `; `;

			if (
				source.node_type === "access" &&
				(source as AccessNode).access.node_type === "access_field"
			) {
				const src_access = source as AccessNode;
				const src_field = (src_access.access as AccessFieldNode).name;
				// Determine if the target is a class var / ref param (needs `->`)
				const tgt_name =
					src_access.target.node_type === "value" ? (src_access.target as ValueNode).value : "";
				const tgt_is_ptr =
					!!status.function_ref_params?.has(tgt_name) || !!status.class_vars?.has(tgt_name);
				if (tgt_is_ptr) status.suppress_dereference = true;
				build_node(src_access.target, status);
				status.suppress_dereference = false;
				status.code += tgt_is_ptr ? `->${src_field} = ` : `.${src_field} = `;
				build_node(swap_expr, status);
			} else if (source.node_type === "value") {
				const src_name = (source as ValueNode).value;
				status.code += `${src_name} = `;
				build_node(swap_expr, status);
			}
		}
	}

	// The ref-string reclaim wrapper: the displaced pairs are borrowed-dead
	// after the call — free them inside the wrapper and forward the call's
	// value (when it has one) out of it. The free is guarded on the slot no
	// longer holding the captured pair: a MAY-store callee that skipped its
	// store leaves the very pair the caller captured in the slot, and the
	// scope-exit auto_free (or the container's own reclaim) still owns it —
	// freeing here would double-free it (the audit run's stale-free).
	if (ref_string_reclaims.length > 0) {
		status.code += `; `;
		for (const r of ref_string_reclaims) {
			status.code += `if (${r.lvalue}.ptr != ${r.temp}.ptr) { free(${r.temp}.ptr); } `;
		}
		if (ref_string_reclaim_ret) status.code += ref_string_reclaim_ret;
		// The trailing semicolon is REQUIRED: a GNU statement expression's
		// value is its final expression-STATEMENT, and clang rejects the
		// bare-expression form ("expected ';' after expression") — the
		// malformed-value-position shape (see test/ref_param_string_assign).
		status.code += `; })`;
	}

	// The inline capturing lambda args' descriptors are now borrowed-dead:
	// run the uniform free-if-owned arm (CLOSURE.md) inside the wrapper and
	// forward the call's value out of it.
	if (lambda_arg_temps.size > 0) {
		for (const tmp of lambda_arg_temps.values()) {
			status.code += `; ${closure_dispose_arm(tmp)}`;
		}
		if (lambda_ret_tmp) status.code += `; ${lambda_ret_tmp}`;
		status.code += `; })`;
	}
	if (arg_wraps) status.code += `; })`;

	// mv parameter handling: when a class-typed variable (or a hoisted
	// temporary like `_param_N`) is passed with `mv`, ownership transfers
	// to the callee. Remove it from scoped_declarations so auto_free won't
	// free it at scope exit (would double-free or UAF).
	// A tuple literal's element that was hoisted to a temp (`[mk(50), "x"]`
	// binds the call to `_param_N`) now belongs to the tuple, whose
	// scope-exit walk destroys it: flag the temp moved so its own destroy
	// doesn't run as well.
	if (node.name.startsWith("_Tuple_")) {
		for (const param of node.params) {
			if (param.node_type !== "value") continue;
			const temp = (param as ValueNode).value;
			const temp_flag = temp.startsWith("_param_") ? status.c_mv_owns_flags?.get(temp) : undefined;
			if (temp_flag === undefined) continue;
			// The init copies the struct's bytes as they are, so a struct
			// with a `#destroy` or owned fields (an `mv string`, an array)
			// moves into the tuple. A nested tuple's strings are detached by
			// the init, so its temp still frees the originals.
			const temp_type = (param as ValueNode).type?.name;
			const temp_struct = status.structs.find((s) => s.name === temp_type && !s.is_class);
			if (!temp_struct || temp_struct.is_simple_type || temp_struct.name.startsWith("_Tuple_")) {
				continue;
			}
			if (!has_destroy(temp_struct) && !temp_struct.is_owning) continue;
			if (!status.pending_mv_owns_sets) status.pending_mv_owns_sets = [];
			status.pending_mv_owns_sets.push(`${temp_flag} = 1;`);
		}
	}
	release_moved_args(node, status);
}

/** Drop the caller's claim on each argument the call took with `mv`. */
export function release_moved_args(
	node: FunctionCallNode | AccessFunctionCallNode,
	status: BuildStatus,
): void {
	if (node.move_param_indices) {
		for (const idx of node.move_param_indices) {
			const param = node.params[idx];
			if (param?.node_type === "value") {
				const vname = (param as ValueNode).value;
				// Search every scope frame (current + enclosing on c_scope_stack):
				// a `mv` inside an if/loop branch must also transfer ownership
				// of a variable declared in an OUTER scope, or that scope's exit
				// cleanup reclaims the value the callee now owns (double-free).
				const decl_hit = find_decl_in_c_scopes(status, vname);
				// D3 transfer: a `mv string` argument hands the buffer to the
				// callee — it frees the pair at its exit, so the donor's
				// scope-exit free is suppressed (the runtime owns-flag when
				// the donor carries one — a conditional call site keeps its
				// not-taken path's free — else the moved splice). A donor the
				// ownership predicate cannot vouch for (a rodata literal
				// alias, a borrow temp, a bare string param) was materialized
				// into an owned copy at the argument expression above and has
				// nothing to drop. Class/trait args genuinely transfer the
				// pointer and stay spliced. Resolve the type from the
				// declaration (a bare variable reference's ValueNode.type is
				// unset post-monomorphization); this gate covers generic
				// bodies the check-time filter can't see into.
				const tname = decl_hit?.frame[decl_hit.index].type?.name ?? (param as ValueNode).type?.name;
				// A heap `Array<T>` local handed to a `mv` parameter (an
				// owning struct's field): the new owner frees the buffer. The
				// move may sit on one branch only, so the donor's free can't be
				// dropped statically — clear the donor at the statement
				// boundary instead, and its scope-exit free (null-guarded)
				// reclaims the buffer only on the paths that kept it.
				const hit_decl = decl_hit?.frame[decl_hit.index];
				// A `mv T[]` parameter is the bare data pointer and its callee
				// frees nothing: the donor keeps the buffer.
				const callee_param = node.resolved_function?.params?.filter((p) => !p.is_self_param)[idx];
				if (
					hit_decl?.type?.storage_kind === "heap_array" &&
					callee_param?.type?.storage_kind === "stack_array"
				) {
					continue;
				}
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
					// The convention's exceptions (`#init`, generic monos,
					// nullable params) keep the copy convention: their callee
					// strdups, so the caller's records stay live and free the
					// argument at scope exit.
					const callee_params = node.resolved_function?.params?.filter((p) => !p.is_self_param);
					if (!param_is_string_transfer(node.resolved_function, callee_params?.[idx])) continue;
					if (string_transfer_donor_owns_heap(status, vname)) {
						const src_flag = status.c_mv_owns_flags?.get(vname);
						if (src_flag !== undefined) {
							// The flag set is a statement, but this walk runs
							// mid-expression (`var n = f(mv s)`) — park it and
							// let the statement boundary flush it. The
							// flag-guarded free keeps the not-taken path of a
							// CONDITIONAL call reclaiming, so the name must NOT
							// also join moved_string_vars (that skip is
							// unconditional).
							if (!status.pending_mv_owns_sets) status.pending_mv_owns_sets = [];
							status.pending_mv_owns_sets.push(`${src_flag} = 1;`);
						} else {
							if (!status.moved_string_vars) status.moved_string_vars = new Set();
							status.moved_string_vars.add(vname);
						}
					}
					continue;
				}
				// An enum-with-data `mv` arg also keeps caller ownership:
				// the mv Buffer/List store_T takes an independent deep copy
				// (`<Enum>_copy`), so the caller's temp is left in
				// scoped_declarations and auto_free reclaims its payloads.
				if (tname && status.enums.find((e) => e.name === tname && e.has_associated_data)) continue;
				const decl_struct = decl_hit
					? status.structs.find((s) => s.name === tname && !s.is_simple_type)
					: undefined;
				const is_value_struct = !!decl_struct && !decl_struct.is_class;
				const prefix = `${vname}.`;
				// A TRANSFER param (a `mv T` parameter of a pass-by-value mv
				// struct — see move_owned_param_indices): the callee's seeded
				// records own the strings now, so the records are dropped
				// WITHOUT freeing — freeing here (or at scope exit) would
				// double free with the callee's exit. The plain mv convention
				// (mv containers strdup their own copies) still releases the
				// caller's originals.
				// STRUCT_PLAN_3 B2: a `Box<T>(mv x)` construction
				// SHALLOW-copies x — ownership of the pointee's state moves
				// with the bytes (the wrapper's `mv T __value` is the design).
				// The callee-copies release would free the very strings the box
				// now owns — treat it as a transfer.
				const box_ctor_transfer = is_box_type(node.name, status.structs);
				// B1 full cutover: a `mv T` PARAMETER of a declared-mv value
				// struct makes the callee the field owner (the moved-param
				// teardown frees the fields at its exit — build_function_node),
				// so the caller drops its records without freeing even when the
				// check-side move_owned_param_indices stamp is absent (its pbv
				// gate excludes mv types).
				const callee_move_param = !!node.resolved_function?.params?.filter((p) => !p.is_self_param)[
					idx
				]?.is_moved;
				const transfer =
					box_ctor_transfer ||
					(node.move_owned_param_indices?.includes(idx) ?? false) ||
					callee_move_param;
				// An owning `mv` value-struct local carries a runtime moved
				// flag: a CONDITIONAL transfer-move must keep the local's
				// scope-exit destroy live on the not-moved path, guarded on the
				// flag. Keep the decl (don't splice) and set the flag instead of
				// marking status.moved, so auto_free emits the flag-guarded
				// destroy (which frees the struct's fields when the move did
				// not happen).
				const owns_flag = status.c_mv_owns_flags?.get(vname);
				const use_flag =
					!!owns_flag &&
					is_value_struct &&
					transfer &&
					decl_struct?.is_owning === true &&
					!decl_struct.name.startsWith("_Tuple_") &&
					!decl_struct.name.startsWith("_Anon_");
				if (decl_hit && !use_flag) decl_hit.frame.splice(decl_hit.index, 1);
				if (is_value_struct) {
					for (const key of Array.from(status.heap_string_fields ?? [])) {
						if (key.startsWith(prefix)) {
							if (!transfer) {
								if (!status.pending_string_releases) status.pending_string_releases = [];
								status.pending_string_releases.push(`free(${key}.ptr);`);
							}
							status.heap_string_fields!.delete(key);
						}
					}
				}
				if (use_flag) {
					if (!status.pending_mv_owns_sets) status.pending_mv_owns_sets = [];
					status.pending_mv_owns_sets.push(`${owns_flag} = 1;`);
					continue;
				}
				// Record that this variable's value has been moved out. A later
				// reassignment (`a = null` / `a = Box(2)`) must NOT reclaim the
				// old (already-transferred) value — the callee now owns it.
				if (!status.moved) status.moved = new Set();
				status.moved.add(vname);
			}
		}
	}
}

/** Whether a parameter is two C parameters: the value and its `_has` flag. */
export function takes_has_flag(p: ParameterNode, status: BuildStatus): boolean {
	if (p.is_self_param || p.is_ref || p.type.is_ref) return false;
	return has_null_flag(p.type, status);
}

/**
 * Build a call through a func value whose result is `type`. A nullable one
 * comes back with its `_has` flag through a hidden last argument: the
 * consumer's flag, or a throwaway one.
 */
export function build_func_value_call(
	type: Type | undefined,
	status: BuildStatus,
	build: (flag: string | undefined) => void,
): void {
	if (!has_null_flag(type, status)) {
		build(undefined);
		return;
	}
	const flag = status.current_nullable_call_flag;
	status.current_nullable_call_flag = undefined;
	const temp = flag ?? `_nsd_${ns_default_counter++}`;
	if (!flag) status.code += `({ unsigned char ${temp} = 0; `;
	build(temp);
	if (!flag) status.code += `; })`;
	status.current_nullable_call_flag = flag;
}

/**
 * The C type for one cast parameter of an indirect (closure-descriptor) call,
 * derived from the ARGUMENT node. A func-valued argument is a descriptor
 * pointer; everything else renders through the ordinary parameter emitter
 * (struct/class/trait/string shapes included).
 */
/**
 * One argument of a call through a func VALUE. A value struct, a trait object
 * and a `ref` all ride as a pointer, as they do for a named callee; everything
 * else is passed by value.
 */
export function build_func_value_arg(
	arg: BaseNode,
	sig_param: ParameterNode | undefined,
	is_ref: boolean,
	status: BuildStatus,
): void {
	if (sig_param && takes_has_flag(sig_param, status)) {
		if (arg.node_type === "value" && (arg as ValueNode).value === "null") {
			status.code += is_nullable_scalar_type(sig_param.type, status)
				? `0, 0`
				: `(void *)&(struct ${mono_type_name(sig_param.type)}){0}, 0`;
			return;
		}
		build_func_value_bytes(arg, sig_param, is_ref, status);
		status.code += `, `;
		emit_nullable_arg_flag(arg, status);
		return;
	}
	build_func_value_bytes(arg, sig_param, is_ref, status);
}

/** The value itself: what a nullable parameter's `_has` flag follows. */
function build_func_value_bytes(
	arg: BaseNode,
	sig_param: ParameterNode | undefined,
	is_ref: boolean,
	status: BuildStatus,
): void {
	const type = type_from_value_node(arg);
	if (sig_param?.type.name === "string" && !sig_param.type.is_array && !sig_param.type.is_view) {
		const value = arg.node_type === "value" ? (arg as ValueNode).value : undefined;
		if (value === "null") {
			status.code += `(nomen_string){0, 0}`;
			return;
		}
		// A `mv string` parameter's callee frees it: bytes that aren't the
		// argument's own to give (a literal, a borrow) go as a copy.
		if (
			typeof value === "string" &&
			param_is_string_transfer(undefined, sig_param) &&
			!string_transfer_donor_owns_heap(status, value)
		) {
			status.code += `nomen_str_dup(`;
			build_node(arg, status);
			status.code += `)`;
			return;
		}
	}
	const struct_name = type?.name ? mono_type_name(type) : "";
	const by_value = !!type && (type.is_array || type.is_view || type.is_pointer);
	const is_value_struct =
		!by_value &&
		status.structs.some(
			(s) => s.name === struct_name && !s.is_simple_type && !s.is_class && !s.is_generic,
		);
	const is_trait = !by_value && status.traits.some((t) => t.name === type?.name);
	if (!is_ref && !is_value_struct && !is_trait) {
		build_node(arg, status);
		return;
	}
	const name = arg.node_type === "value" ? (arg as ValueNode).value : undefined;
	// The callee's `void **` for a `ref` trait needs a slot holding the
	// conformer's address.
	const boxes_ref =
		is_ref && is_value_struct && status.traits.some((t) => t.name === sig_param?.type.name);
	if (boxes_ref) status.code += `&(void *){ `;
	if (name !== undefined && is_trait && !is_ref && status.ref_trait_params?.has(name)) {
		// `*name` is the boxed handle a bare trait param receives.
		build_node(arg, status);
	} else if (
		name !== undefined &&
		(status.function_ref_params?.has(c_function_name(name)) || status.class_vars?.has(name))
	) {
		// Already a pointer: pass it on.
		if (is_value_struct || is_trait) status.code += `(void *)`;
		status.suppress_dereference = true;
		build_node(arg, status);
		status.suppress_dereference = false;
	} else if (arg.node_type === "func_call" && is_value_struct) {
		status.code += `(void *)(struct ${struct_name}[1]){ `;
		build_node(arg, status);
		status.code += ` }`;
	} else {
		status.code += is_ref && !is_value_struct ? `&` : `(void *)&`;
		build_node(arg, status);
	}
	if (boxes_ref) status.code += ` }`;
}

function c_cast_param_type(p: BaseNode, status: BuildStatus): string {
	const t = type_from_value_node(p);
	if (
		p.node_type === "func" ||
		t?.name === "func" ||
		(p as unknown as { resolved_function?: unknown }).resolved_function
	) {
		return "struct nomen_closure *";
	}
	const saved = status.code;
	status.code = "";
	build_parameter_node(new ParameterNode(0, "", t), status);
	const out = status.code;
	status.code = saved;
	return out;
}

let ns_default_counter = 0;
export function reset_ns_default_counter() {
	ns_default_counter = 0;
}

/**
 * Emit the caller-side `_has` flag value for a nullable struct argument.
 * The arg corresponds to a `T?` callee parameter; the call site passes both
 * the struct address (already emitted before this call) and its flag value
 * (this helper). `null` literal → 0; a bare nullable-struct variable /
 * field-access arg → its built `_has` flag expression; a non-nullable
 * struct value (a fresh constructor, a hoisted `_param_N`, a non-nullable
 * local) → 1 (it's a real value being lifted into the nullable param type).
 */
export function emit_nullable_arg_flag(arg: BaseNode, status: BuildStatus) {
	// `null` literal
	if (arg.node_type === "value" && (arg as ValueNode).value === "null") {
		status.code += `0`;
		return;
	}
	// Bare variable: forward its flag IF the variable itself is a nullable
	// struct value or nullable scalar (a `var T? x = ...` local). A
	// non-nullable struct value (a hoisted `_param_N` from a constructor, a
	// plain `T x` local) is being lifted into the nullable param type —
	// emit `1`.
	if (arg.node_type === "value") {
		const vn = arg as ValueNode;
		if (is_nullable_struct_type(vn.type, status) || is_nullable_scalar_type(vn.type, status)) {
			status.code += `${has_flag_name(vn.value)}`;
		} else {
			status.code += `1`;
		}
		return;
	}
	// Field access `obj.field` / `obj->field` — if the field's type is a
	// nullable struct or nullable scalar, build the lvalue and append `_has`.
	// Otherwise (a non-nullable struct field being lifted), emit `1`.
	if (arg.node_type === "access" && (arg as AccessNode).access.node_type === "access_field") {
		const t = type_from_value_node(arg);
		if (is_nullable_struct_type(t, status) || is_nullable_scalar_type(t, status)) {
			const saved = begin_code_scratch(status);
			build_node(arg, status);
			const expr = end_code_scratch(status, saved);
			status.code += `${expr}_has`;
		} else {
			status.code += `1`;
		}
		return;
	}
	// Anything else (function call result, operation, etc.) — assume non-null.
	status.code += `1`;
}

/**
 * A `...Trait` pack: `(len, (void *[]){ ... })`, each element a trait-object
 * pointer. A borrowed pack points at the caller's values (a call result gets
 * a call-scoped compound-literal temp); a `mv` pack heap-boxes every value
 * struct, and the callee destroys and frees each element at exit.
 */
/**
 * A variadic pack of plain values or structs: `(len, (T[]){ ... })`. A `mv`
 * element hands its ownership to the callee (as in an array literal): the
 * donor's scope-exit reclaim must skip it.
 */
function emit_value_pack_c(arr: ArrayValuesNode, status: BuildStatus): void {
	status.code += `${arr.values.length}, (${c_type(mono_type_name(arr.type))}[]){`;
	for (let j = 0; j < arr.values.length; j++) {
		if (j > 0) status.code += ", ";
		const value = arr.values[j];
		const donor_flag =
			value.node_type === "value" && (value as ValueNode).is_moved
				? status.c_mv_owns_flags?.get((value as ValueNode).value)
				: undefined;
		if (donor_flag) (status.pending_mv_owns_sets ??= []).push(`${donor_flag} = 1;`);
		build_node(value, status);
	}
	status.code += "}";
}

/**
 * The variadic pack argument of a call, when `index` is it: emits the
 * `(len, elements)` pair and returns true. Shared by free and method calls.
 */
export function emit_variadic_pack_c(
	node: FunctionCallNode,
	index: number,
	status: BuildStatus,
): boolean {
	if (!node.variadic_param_name) return false;
	const arg = node.params[index];
	if (arg?.node_type !== "array") return false;
	if (node.params.findIndex((p) => p.node_type === "array") !== index) return false;
	const arr = arg as ArrayValuesNode;
	if (status.traits.some((t) => t.name === arr.type?.name)) {
		emit_trait_pack_c(node, arr, index, status);
	} else {
		emit_value_pack_c(arr, status);
	}
	return true;
}

function emit_trait_pack_c(
	node: FunctionCallNode,
	arr: ArrayValuesNode,
	index: number,
	status: BuildStatus,
): void {
	const callee_param = node.resolved_function?.params?.filter((p) => !p.is_self_param)[index];
	const owned = !!callee_param?.is_moved;
	status.code += `${arr.values.length}, (void *[]){`;
	arr.values.forEach((value, j) => {
		if (j > 0) status.code += ", ";
		const vtype = type_from_value_node(value);
		const vstruct = vtype
			? status.structs.find(
					(st) => st.name === mono_type_name(vtype) && !st.is_simple_type && !st.is_generic,
				)
			: undefined;
		if (!vstruct || vstruct.is_class) {
			// A class instance or a trait handle is already the object pointer.
			const donor_flag =
				owned && value.node_type === "value" && (value as ValueNode).is_moved
					? status.c_mv_owns_flags?.get((value as ValueNode).value)
					: undefined;
			if (donor_flag) (status.pending_mv_owns_sets ??= []).push(`${donor_flag} = 1;`);
			status.code += `(void *)`;
			build_node(value, status);
			return;
		}
		if (value.node_type === "value") {
			if (owned) {
				emit_boxed_value_struct_c(status, value, vstruct);
				const flag = status.c_mv_owns_flags?.get((value as ValueNode).value);
				if (flag) (status.pending_mv_owns_sets ??= []).push(`${flag} = 1;`);
				return;
			}
			const already_ptr = !!status.function_ref_params?.has(
				c_function_name((value as ValueNode).value),
			);
			status.code += `(void *)${already_ptr ? "" : "&"}`;
			status.suppress_dereference = true;
			build_node(value, status);
			status.suppress_dereference = false;
			return;
		}
		if (owned) {
			status.code += `({ struct ${vstruct.name} *_box = (struct ${vstruct.name} *)malloc(sizeof(struct ${vstruct.name})); *_box = `;
			build_node(value, status);
			status.code += `; (void *)_box; })`;
			return;
		}
		status.code += `(void *)(struct ${vstruct.name}[1]){ `;
		build_node(value, status);
		status.code += ` }`;
	});
	status.code += "}";
}
