import { is_branch_expression } from "../build_common/branching_join.ts";
import flatten_null_chain from "../build_common/null_chain.ts";
import { is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import {
	is_nullable_enum_with_data,
	has_flag_name,
	is_nullable_struct_type,
} from "../build_common/nullable_struct.ts";
import {
	is_call_expression,
	is_owned_result,
	is_producer_call,
	lazy_scope_value,
} from "../build_common/string_return_analysis.ts";
import { call_returns_borrow, drop_taken_temp } from "../build_common/string_return_analysis.ts";
import { structs_named } from "../build_common/structs_named.ts";
import {
	tuple_join_arm_copies,
	tuple_join_string_fields,
} from "../build_common/tuple_join_copies.ts";
import { get_built_in_type, is_float_type } from "../built_in_types.ts";
import { is_int_literal, parse_int_literal_bigint } from "../int_literal.ts";
import AccessNode from "../nodes/AccessNode.ts";
import ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import type GroupedNode from "../nodes/GroupedNode.ts";
import type IfElseNode from "../nodes/IfElseNode.ts";
import OperationNode from "../nodes/OperationNode.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { emit_nursery_joins_on_return_c } from "./build_async_block_node.ts";
import { owning_payload_cases } from "./build_match_node.ts";
import build_node from "./build_node.ts";
import { emit_chain_tests } from "./build_null_chain_value.ts";
import type BuildStatus from "./BuildStatus.ts";
import { record_moves_in_place } from "./utils/build_condition.ts";
import c_function_name from "./utils/c_function_name.ts";
import { reclaim_all_c_scopes } from "./utils/c_scope.ts";
import c_type from "./utils/c_type.ts";
import { begin_code_scratch, end_code_scratch } from "./utils/code_scratch.ts";
import { enum_with_data_side, static_enum_case } from "./utils/enum_eq.ts";
import { trait_field_flag_lvalues } from "./utils/trait_field_lvalue.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import { c_view_string_arg, is_view_value } from "./utils/view_value.ts";

/** Sized integer types narrower than C's `int`, and their C spellings. */
const PROMOTED_SIZED: Record<string, string> = {
	int8: "signed char",
	uint8: "unsigned char",
	int16: "short",
	uint16: "unsigned short",
};

/** 32-bit integer types. C computes them in 32 bits, except that an integer
 *  literal is emitted as a 64-bit `long` (`31L`), which widens the operation. */
const LITERAL_WIDENED: Record<string, string> = {
	int32: "int",
	uint32: "unsigned int",
};

/** Whether an integer literal appears in the arithmetic `node` is built of. */
function has_int_literal(node: BaseNode | undefined): boolean {
	if (node?.node_type === "value") {
		const value = (node as ValueNode).value;
		return typeof value === "string" && is_int_literal(value);
	}
	if (node?.node_type === "grouped") return has_int_literal((node as GroupedNode).value);
	if (node?.node_type !== "op") return false;
	const op = node as OperationNode;
	return has_int_literal(op.left_value) || has_int_literal(op.right_value);
}

/** 64-bit signed integer types: their C spelling and unsigned counterpart. */
const WRAP_SAFE_SIGNED: Record<string, [string, string]> = {
	int: ["long long", "unsigned long long"],
	int64: ["long long", "unsigned long long"],
};

export default function build_operation_node(node: OperationNode, status: BuildStatus) {
	// C promotes 8- and 16-bit operands to `int`, so `uint8 200 + 100` is 300
	// until it is stored: cast the result back so a comparison or a wider use
	// sees the wrapped value (SPEC "Integer Overflow").
	// `/` too: `int8 -128 / -1` is 128 in C's int. (`%` only leaves the
	// range for a mixed-signedness operand pair — `uint16 % int32` — but
	// the cast is free when it doesn't.)
	const narrow =
		(node.op === "+" ||
			node.op === "-" ||
			node.op === "*" ||
			node.op === "/" ||
			node.op === "%" ||
			node.op === "<<" ||
			node.op === "u-") &&
		!node.operator_func &&
		!node.type?.is_array
			? (PROMOTED_SIZED[node.type?.name ?? ""] ??
				// A shift takes its width from the left operand alone.
				(has_int_literal(node.left_value) || (node.op !== "<<" && has_int_literal(node.right_value))
					? LITERAL_WIDENED[node.type?.name ?? ""]
					: undefined))
			: undefined;
	// A regrouped integer sum (reroot_carried_adds) may wrap where the
	// source's did not: lower it through unsigned arithmetic, since signed
	// overflow is UB in C (SPEC "Integer Overflow": Nomen integers wrap).
	const signed_wrap = node.wrap_safe ? WRAP_SAFE_SIGNED[node.type?.name ?? ""] : undefined;
	if (signed_wrap && (node.op === "+" || node.op === "-")) {
		status.code += `((${signed_wrap[0]})((${signed_wrap[1]})`;
		build_node(node.left_value, status);
		status.code += ` ${node.op} (${signed_wrap[1]})`;
		build_node(node.right_value, status);
		status.code += `))`;
		return;
	}
	if (narrow) status.code += `((${narrow})(`;
	build_operation_node_inner(node, status);
	if (narrow) status.code += `))`;
}

function build_operation_node_inner(node: OperationNode, status: BuildStatus) {
	// Resolve a deferred == / != operator (set during generic-body checking
	// when the operands were unresolved type params) against the now-concrete
	// operand type. If the struct defines `eq`/`ne`, dispatch to it; otherwise
	// clear the marker so the builtin comparison path handles it.
	if (node.operator_func?.deferred) {
		// After monomorphization, at least one operand has a concrete
		// substituted type (ValueNodes are substituted; access-func results
		// like `load_T()` may keep the generic "T"). Try both sides.
		let left_type = type_from_value_node(node.left_value);
		let struct = structs_named(status.structs, left_type.name).at(0);
		if (!struct) {
			const right_type = type_from_value_node(node.right_value);
			struct = structs_named(status.structs, right_type.name).at(0);
		}
		const target = node.operator_func.func_name;
		const dual = target === "eq" ? "ne" : "eq";
		let func = struct?.functions.find((f) => f.name === target);
		let invert = false;
		if (!func && struct) {
			func = struct.functions.find((f) => f.name === dual);
			invert = !!func;
		}
		if (func && struct) {
			node.operator_func = {
				struct_name: struct.name,
				func_name: func.name,
				invert,
			};
		} else {
			node.operator_func = undefined;
		}
	}

	if (node.op === "!") {
		status.code += `!`;
		build_node(node.right_value, status);
	} else if (node.op === "u-") {
		// Unary minus: emit C unary `-`. The operand is wrapped by the binary
		// builder if it's itself an operation; otherwise (variable/call/access)
		// C's unary `-` binds tighter than any binary operator, so no parens
		// are needed.
		status.code += `-`;
		build_node(node.right_value, status);
	} else if (node.op === "p!") {
		// Postfix `!` (ERRORS_PLAN): evaluate the Result once into a
		// statement-expression temp; the FAIL case returns from the
		// enclosing function with the error payload — the same
		// destroy-walking early return a `return` emits (the binding being
		// initialized holds nothing yet, so its slot is spliced out of the
		// reclaim and restored for the ok path's scope-exit free); the OK
		// case yields the payload. Ownership per arm mirrors `!!`:
		// producer arms transfer their fresh buffers, alias arms (a
		// variable read) strdup strings.
		const left_type = type_from_value_node(node.left_value);
		const mono = left_type?.name ?? "";
		const id = ns_tmp_counter;
		ns_tmp_counter += 1;
		const ok_field = node.coalesce_ok_field || "value";
		const fail_field = node.propagate_fail_field || "err";
		const left_is_producer = is_owned_result(node.left_value);
		const is_string = node.type?.name === "string";
		status.code += `({ struct ${mono} _pb_${id} = `;
		build_node(node.left_value, status);
		drop_taken_temp(node.left_value, status);
		const rv_mono = status.function_return_type?.name ?? mono;
		status.code += `; if (_pb_${id}.tag != ${mono}_ok) { struct ${rv_mono} _rv_${id}; `;
		if (node.propagate_into) {
			// Composed set widening: build the member's origin-tagged value in
			// a temp, then land it in the RETURN Result's fail slot (the outer
			// tag is the enclosing enum's `fail`, never the inner anon tag).
			const pi = node.propagate_into;
			status.code += `struct ${pi.mono} _av_${id}; `;
			status.code += `_av_${id}.tag = ${pi.mono}_${pi.case}; _av_${id}._data._${pi.case}.${pi.field} = _pb_${id}._data._fail.${fail_field}; `;
			status.code += `_rv_${id}.tag = ${pi.outer_mono}_fail; _rv_${id}._data._fail.${pi.outer_field} = _av_${id}; `;
		} else if (node.propagate_set) {
			// The same from a smaller set: whichever member it holds.
			const ps = node.propagate_set;
			const held = `_pb_${id}._data._fail.${fail_field}`;
			status.code += `struct ${ps.into} _av_${id}; switch (${held}.tag) { `;
			ps.cases.forEach((c, i) => {
				// (The last is `default`, so clang sees `_av` always set.)
				status.code += i === ps.cases.length - 1 ? `default: ` : `case ${ps.mono}_${c.from}: `;
				status.code += `_av_${id}.tag = ${ps.into}_${c.to}; _av_${id}._data._${c.to}.${c.to_field} = ${held}._data._${c.from}.${c.from_field}; break; `;
			});
			status.code += `} _rv_${id}.tag = ${ps.outer_mono}_fail; _rv_${id}._data._fail.${ps.outer_field} = _av_${id}; `;
		} else if (left_is_producer) {
			// The temp owns the payload — move the bytes (fail_init would
			// strdup and orphan the temp's copy). The tag/ctor come from the
			// ENCLOSING result type: a unit enclosing (`out ! E`) has the
			// same fail layout under a different ok case.
			status.code += `_rv_${id}.tag = ${rv_mono}_fail; _rv_${id}._data._fail.${fail_field} = _pb_${id}._data._fail.${fail_field}; `;
		} else {
			status.code += `_rv_${id} = ${rv_mono}_fail_init(_pb_${id}._data._fail.${fail_field}); `;
		}
		// Bindings that hold nothing yet must not be freed on the fail path:
		// the checker-stamped in-flight binding (a user `var x = ...!`) and
		// any HOISTED temp whose initializer IS this p! node (the lift's
		// `_param_N = <p!>` arg hoist — its declaration is registered before
		// the initializer builds).
		const in_flight = (d: { name: string; value?: BaseNode | null }) =>
			d.name === node.in_flight_binding || d.value === node;
		const frames = [status.scoped_declarations, ...(status.c_scope_stack ?? [])];
		const spliced: {
			frame: (typeof frames)[number];
			index: number;
			decl: (typeof frames)[number][number];
		}[] = [];
		for (const frame of frames) {
			let di = frame.findIndex((d) => in_flight(d));
			while (di !== -1) {
				const [decl] = frame.splice(di, 1);
				spliced.push({ frame, index: di, decl });
				di = frame.findIndex((d) => in_flight(d));
			}
		}
		emit_nursery_joins_on_return_c(status);
		reclaim_all_c_scopes(status);
		// Restore the bookings (descending index order keeps positions valid)
		// so the ok path's scope-exit free still covers them.
		for (const { frame, index, decl } of spliced.reverse()) {
			frame.splice(index, 0, decl);
		}
		status.code += `return _rv_${id}; } `;
		if (!node.coalesce_ok_field) {
			// A value-less operand (`close()!`) yields nothing.
			status.code += `(void)0; })`;
		} else if (is_string && !left_is_producer) {
			status.code += `nomen_str_dup(_pb_${id}._data._ok.${ok_field}); })`;
		} else {
			status.code += `_pb_${id}._data._ok.${ok_field}; })`;
		}
	} else if (node.op === "!!") {
		// `result !! fallback` (ERRORS_PLAN): evaluate the Result once into
		// a statement-expression temp, then pick the ok payload or the
		// fallback. Ownership per string arm (the audit runtime verifies
		// every shape in test/errors.test.ts): a PRODUCER arm (a call — the
		// call temp's fresh buffer transfers to the consumer) yields
		// directly; a variable read or a literal aliases its owner or
		// rodata, so it is dup'd into an independently owned copy
		// (nomen_str_dup, the `??` convention). Non-string payloads ride
		// ordinary value semantics (scalars copy; struct payloads alias
		// exactly like assignment).
		const left_type = type_from_value_node(node.left_value);
		const mono = left_type?.name ?? "";
		const id = ns_tmp_counter;
		ns_tmp_counter += 1;
		const field = node.coalesce_ok_field || "value";
		const tag_const = `${mono}_ok`;
		const left_is_producer = is_owned_result(node.left_value);
		const right_is_producer = is_producer_call(node.right_value);
		// A call's Result is a temp nobody else owns: when the fallback is
		// taken, an owning error payload (an `mv error` case carrying a
		// string, say) dies here. A variable's Result is reclaimed by its
		// owner's scope exit instead.
		const result_enum = status.enums.find((e) => e.name === mono);
		const reclaim_fail =
			left_is_producer &&
			!!result_enum &&
			owning_payload_cases(result_enum, status).some((c) => c.name !== "ok");
		drop_taken_temp(node.left_value, status);
		const on_fail = reclaim_fail ? `${mono}_free_payloads(&_rco_${id}), ` : "";
		if (node.unchecked_ok) {
			// The lowered `!! return` unwrap: the ok case is proven, so the
			// payload is read directly (a string alias is still dup'd).
			const dup = node.type?.name === "string" && !left_is_producer;
			status.code += `({ struct ${mono} _rco_${id} = `;
			build_node(node.left_value, status);
			status.code += `; ${dup ? "nomen_str_dup(" : ""}_rco_${id}._data._ok.${field}${dup ? ")" : ""}; })`;
			// An owning payload moved out (the checker stamps the hidden
			// binding): the binding's scope-exit reclaim must not free it too.
			if (node.left_value.node_type === "value" && (node.left_value as ValueNode).is_moved) {
				if (!status.moved) status.moved = new Set();
				status.moved.add((node.left_value as ValueNode).value);
			}
		} else if (node.type?.name === "string") {
			status.code += `({ struct ${mono} _rco_${id} = `;
			build_node(node.left_value, status);
			status.code += `; _rco_${id}.tag == ${tag_const} ? ${left_is_producer ? "" : "nomen_str_dup("}_rco_${id}._data._ok.${field}${left_is_producer ? "" : ")"}`;
			status.code += ` : (${on_fail}${right_is_producer ? "" : "nomen_str_dup("}(`;
			build_node(node.right_value, status);
			status.code += `)${right_is_producer ? "" : ")"}); })`;
		} else if (tuple_join_string_fields(node.type, status)) {
			// A tuple holding strings: the binding owns every string field on
			// both arms (build_declaration_node.ts records a `!!` tuple init),
			// so an arm copies the fields it doesn't hand over
			// (tuple_join_copies.ts).
			const fields = tuple_join_string_fields(node.type, status)!;
			// Decided before the arms are built: building `mv s` drops `s`
			// from the heap strings.
			const copies = (arm: BaseNode): string[] =>
				tuple_join_arm_copies(arm, fields, status.heap_strings, true);
			const left_copies = copies(node.left_value);
			const right_copies = copies(node.right_value);
			const v = `_rcv_${id}`;
			const dup = (copies: string[]): string =>
				copies.map((f) => `${v}.${f} = nomen_str_dup(${v}.${f});`).join(" ");
			status.code += `({ struct ${mono} _rco_${id} = `;
			build_node(node.left_value, status);
			status.code += `; struct ${node.type!.name} ${v}; if (_rco_${id}.tag == ${tag_const}) { ${v} = _rco_${id}._data._ok.${field}; ${dup(left_copies)} } else { ${reclaim_fail ? `${mono}_free_payloads(&_rco_${id}); ` : ""}${v} = (`;
			// A value moved into the fallback (`!! [0, mv s]`) is handed over
			// only on this arm (see the general case below).
			const pending_before = status.pending_mv_owns_sets?.length ?? 0;
			build_node(node.right_value, status);
			const cleared = status.pending_mv_owns_sets?.splice(pending_before) ?? [];
			status.code += `); ${cleared.join(" ")} ${dup(right_copies)} } ${v}; })`;
		} else {
			status.code += `({ struct ${mono} _rco_${id} = `;
			build_node(node.left_value, status);
			status.code += `; _rco_${id}.tag == ${tag_const} ? _rco_${id}._data._ok.${field} : `;
			if (on_fail) status.code += `(${on_fail}`;
			// A heap array the fallback hands to its owner (`!! [0]` wrapped
			// in a generic's payload ctor) is cleared where the fallback runs,
			// not at the statement boundary: on the ok path the temp still
			// owns its buffer and its null-guarded scope-exit free reclaims it.
			const pending_before = status.pending_mv_owns_sets?.length ?? 0;
			const fallback_start = status.code.length;
			status.code += `(`;
			build_node(node.right_value, status);
			status.code += `)`;
			const cleared = status.pending_mv_owns_sets?.splice(pending_before) ?? [];
			if (cleared.length) {
				const fallback = status.code.slice(fallback_start);
				status.code = status.code.slice(0, fallback_start);
				status.code += `({ __typeof__(_rco_${id}._data._ok.${field}) _rcf_${id} = ${fallback}; ${cleared.join(" ")} _rcf_${id}; })`;
			}
			if (on_fail) status.code += `)`;
			status.code += `; })`;
		}
	} else if (node.op === "??" && node.null_array_fallback) {
		status.code += `(`;
		build_node(node.left_value, status);
		status.code += ` ? 0 : `;
		build_node(node.right_value, status);
		status.code += `)`;
	} else if (node.op === "??" && node.null_array_coalesce) {
		// `xs ?? fallback` on an `Array<T>?`: the left once, the fallback
		// only when it is null (both are borrowed heap-array pointers).
		const id = ns_tmp_counter++;
		status.code += `({ struct Array_${node.type.name}* _nac_${id} = `;
		build_node(node.left_value, status);
		status.code += `; _nac_${id} ? _nac_${id} : (`;
		build_node(node.right_value, status);
		status.code += `); })`;
	} else if (node.op === "??") {
		// Nullable chaining (ERRORS_PLAN): `a?.b ?? fallback`. The chain's
		// nullness is consumed here — evaluate it once inside an if/else
		// (lazy fallback), per-arm ownership like `??` (string arms dup).
		const flat_chain = flatten_null_chain(node.left_value, (t, f) => {
			const st = structs_named(status.structs, t).findLast((s) => !s.is_generic);
			return st?.fields.find((fld) => fld.name === f)?.type;
		});
		if (flat_chain) {
			const t = node.type;
			const id = ns_tmp_counter++;
			const is_str = t?.name === "string";
			const is_struct =
				!!t?.name &&
				!!structs_named(status.structs, t.name).find(
					(st) => !st.is_simple_type && !st.is_class && !st.is_generic,
				);
			const c_t = is_str
				? "nomen_string"
				: is_struct
					? `struct ${t!.name}`
					: c_type(t?.name || "int");
			// Per-arm ownership (mirrors `!!`): a PRODUCER arm (a call — the
			// call temp's fresh buffer transfers to the consumer) yields
			// directly; an alias arm (a variable/field read, a literal)
			// strdup's into an independently owned copy.
			const value_is_producer = is_producer_call(flat_chain.value);
			const right_is_producer = is_producer_call(node.right_value);
			status.code += `({ ${c_t} _nsc_${id}; if (`;
			// A final member that is itself nullable joins the null test
			// (a field read only: a call would run twice).
			const final_is_field =
				flat_chain.value.node_type === "access" &&
				(flat_chain.value as AccessNode).access.node_type === "access_field";
			status.code += emit_chain_tests(
				final_is_field ? [...flat_chain.hops, flat_chain.value] : flat_chain.hops,
				status,
			);
			status.code += `) { _nsc_${id} = `;
			if (is_str && !value_is_producer) status.code += `nomen_str_dup(`;
			build_node(flat_chain.value, status);
			if (is_str && !value_is_producer) status.code += `)`;
			status.code += `; } else { _nsc_${id} = `;
			if (is_str && !right_is_producer) status.code += `nomen_str_dup(`;
			build_node(node.right_value, status);
			if (is_str && !right_is_producer) status.code += `)`;
			status.code += `; } _nsc_${id}; })`;
			return;
		}
		// `nullable ?? fallback`. For a nullable struct, the flag is `<expr>_has`.
		const left_type = type_from_value_node(node.left_value);
		drop_taken_temp(node.left_value, status);
		drop_taken_temp(node.right_value, status);
		if (left_type?.is_nullable && left_type.name === "string") {
			// Nullable string: null is the in-band {NULL, 0} fat zero — the
			// null test is `left.ptr != 0`. Evaluate the left once. An ALIAS
			// arm (a variable/field read, a literal) is dup'd into an
			// independently owned copy: the result feeds consumers that free
			// it (interpolation args, let bindings, return-boundary
			// ownership), and yielding the payload or the fallback directly
			// would free the left's own buffer at its scope exit (alias →
			// double free) or rodata (the `nullable ?? "literal"` SIGABRT).
			// A PRODUCER arm (a call — the call strdup's every string return,
			// so its buffer is fresh and unaliased) yields DIRECTLY: dup'ing
			// a fresh buffer leaks the original. Per-arm ownership mirrors
			// the chain `??` paths and `!!`. nomen_str_dup is the prelude
			// helper (null-safe) so the arms stay one expression.
			const id = ns_tmp_counter;
			ns_tmp_counter += 1;
			const left_is_producer = is_owned_heap_temp(node.left_value, status);
			const right_is_producer = is_owned_heap_temp(node.right_value, status);
			status.code += `({ nomen_string _nss_${id} = `;
			build_node(node.left_value, status);
			status.code += `; _nss_${id}.ptr ? ${left_is_producer ? "" : "nomen_str_dup("}_nss_${id}${left_is_producer ? "" : ")"}`;
			status.code += ` : ${right_is_producer ? "" : "nomen_str_dup("}(`;
			build_node(node.right_value, status);
			status.code += `)${right_is_producer ? "" : ")"}; })`;
		} else if (is_nullable_scalar_type(left_type, status)) {
			// Nullable scalar (`int? ?? fb`): the flag is `<expr>_has`. A
			// nullable scalar CALL on the LHS must be materialised ONCE (the
			// flag lives in the hidden `_ret_has` out-param) — hoist a value
			// temp + flag temp in a statement expression.
			if (yields_null_flag(node.left_value) && is_nullable_scalar_type(left_type, status)) {
				const id = ns_tmp_counter++;
				const flag = `_nsh_${id}`;
				const val = `_nsv_${id}`;
				const c_t = c_type(left_type.name);
				status.code += `({ unsigned char ${flag} = 0; ${c_t} ${val} = `;
				const old = status.current_nullable_call_flag;
				status.current_nullable_call_flag = flag;
				build_node(node.left_value, status);
				status.current_nullable_call_flag = old;
				status.code += `; ${flag} ? ${val} : `;
				build_node(node.right_value, status);
				status.code += `; })`;
			} else {
				status.code += `(`;
				status.code += build_nullable_has(node.left_value, status);
				status.code += ` ? `;
				build_node(node.left_value, status);
				status.code += ` : `;
				build_node(node.right_value, status);
				status.code += `)`;
			}
		} else if (
			is_nullable_struct_type(left_type, status) ||
			is_nullable_enum_with_data(left_type, status)
		) {
			// Special case: a nullable struct — or nullable enum-with-data —
			// function call on the LHS must be materialised ONCE (calling it
			// twice — once for the flag, once for the value — would duplicate
			// side effects and produce two different return flags). Wrap in a
			// GCC statement-expression that hoists a value temp + flag temp,
			// then yields the chosen value.
			if (
				yields_null_flag(node.left_value) &&
				(is_nullable_struct_type(left_type, status) ||
					is_nullable_enum_with_data(left_type, status))
			) {
				const id = ns_tmp_counter++;
				const flag = `_nsh_${id}`;
				const val = `_nsv_${id}`;
				const type_name = left_type.name;
				status.code += `({ unsigned char ${flag} = 0; struct ${type_name} ${val} = `;
				const old = status.current_nullable_call_flag;
				status.current_nullable_call_flag = flag;
				build_node(node.left_value, status);
				status.current_nullable_call_flag = old;
				status.code += `; ${flag} ? ${val} : `;
				build_node(node.right_value, status);
				status.code += `; })`;
			} else {
				status.code += `(`;
				status.code += build_nullable_has(node.left_value, status);
				status.code += ` ? `;
				build_node(node.left_value, status);
				status.code += ` : `;
				build_node(node.right_value, status);
				status.code += `)`;
			}
		} else {
			status.code += `(`;
			build_node(node.left_value, status);
			status.code += ` ? `;
			build_node(node.left_value, status);
			status.code += ` : `;
			build_node(node.right_value, status);
			status.code += `)`;
		}
	} else if ((node.op === "==" || node.op === "!=") && is_null_comparison(node)) {
		// Nullable chaining (ERRORS_PLAN): `a?.b != null` is "every hop is
		// non-null"; `== null` is its negation.
		const chain_side = flatten_null_chain(node.left_value, (t, f) => {
			const st = structs_named(status.structs, t).findLast((s) => !s.is_generic);
			return st?.fields.find((fld) => fld.name === f)?.type;
		})
			? node.left_value
			: flatten_null_chain(node.right_value, (t, f) => {
						const st = structs_named(status.structs, t).findLast((s) => !s.is_generic);
						return st?.fields.find((fld) => fld.name === f)?.type;
				  })
				? node.right_value
				: undefined;
		if (chain_side) {
			const flat = flatten_null_chain(chain_side, (t, f) => {
				const st = structs_named(status.structs, t).findLast((s) => !s.is_generic);
				return st?.fields.find((fld) => fld.name === f)?.type;
			})!;
			status.code += node.op === "==" ? `(!(` : `((`;
			status.code += emit_chain_tests(flat.hops, status);
			status.code += `))`;
			return;
		}
		// `x == null` / `x != null` against a nullable struct lowers to its
		// companion `_has` flag rather than comparing the struct value to 0.
		const left_is_nullable_string =
			type_from_value_node(node.left_value)?.is_nullable &&
			type_from_value_node(node.left_value)?.name === "string";
		const nullable_side = left_is_nullable_string
			? node.left_value
			: is_nullable_struct_side(node.left_value, status)
				? node.left_value
				: node.right_value;
		const type = type_from_value_node(nullable_side);
		// A nullable STRING is null iff its fat ptr half is NULL (the null
		// value is the in-band {NULL, 0} zero, no `_has` companion).
		if (type?.is_nullable && type.name === "string" && is_owned_heap_temp(nullable_side, status)) {
			// A fresh heap string (`find(x) != null`): nothing else owns it,
			// so test it, free it, and yield the test.
			const id = (status.label_counter = (status.label_counter ?? 0) + 1);
			status.code += `({ nomen_string _nst_${id} = `;
			build_node(nullable_side, status);
			status.code += `; int _nsr_${id} = ${node.op === "==" ? "!" : ""}(_nst_${id}.ptr != 0); `;
			status.code += `free(_nst_${id}.ptr); _nsr_${id}; })`;
		} else if (type?.is_nullable && type.name === "string") {
			// (A `ref string?` parameter builds as `*s`.)
			if (node.op === "==") status.code += `(!((`;
			else status.code += `(((`;
			build_node(nullable_side, status);
			status.code += `).ptr != 0))`;
		} else if (
			is_nullable_scalar_type(type_from_value_node(nullable_side), status) &&
			type?.is_nullable &&
			type.name !== "string"
		) {
			// Nullable scalar: null is the companion `_has` flag, not a value
			// compare (0/false are real values).
			if (yields_null_flag(nullable_side) && is_nullable_scalar_type(type, status)) {
				const id = ns_tmp_counter++;
				const flag = `_nsh_${id}`;
				const val = `_nsv_${id}`;
				const c_t = c_type(type.name);
				status.code += `({ unsigned char ${flag} = 0; ${c_t} ${val} = `;
				const old = status.current_nullable_call_flag;
				status.current_nullable_call_flag = flag;
				build_node(nullable_side, status);
				status.current_nullable_call_flag = old;
				status.code += `; ${node.op === "==" ? `!${flag}` : `(${flag})`}; })`;
			} else {
				const has = build_nullable_has(nullable_side, status);
				// `== null` → !has ; `!= null` → has
				status.code += node.op === "==" ? `(!${has})` : `(${has})`;
			}
		} else if (is_nullable_struct_type(type, status) || is_nullable_enum_with_data(type, status)) {
			// A nullable struct — or nullable enum-with-data — CALL result
			// must be materialised once (calling twice would duplicate side
			// effects). Wrap in a statement-expression that exposes the flag.
			if (
				yields_null_flag(nullable_side) &&
				(is_nullable_struct_type(type, status) || is_nullable_enum_with_data(type, status))
			) {
				const id = ns_tmp_counter++;
				const flag = `_nsh_${id}`;
				const val = `_nsv_${id}`;
				const type_name = type.name;
				status.code += `({ unsigned char ${flag} = 0; struct ${type_name} ${val} = `;
				const old = status.current_nullable_call_flag;
				status.current_nullable_call_flag = flag;
				build_node(nullable_side, status);
				status.current_nullable_call_flag = old;
				status.code += `; ${node.op === "==" ? `!${flag}` : `(${flag})`}; })`;
			} else {
				const has = build_nullable_has(nullable_side, status);
				// `== null` → !has ; `!= null` → has
				status.code += node.op === "==" ? `(!${has})` : `(${has})`;
			}
		} else {
			build_default_binary(node, status);
		}
	} else if (
		(node.op === "==" || node.op === "!=") &&
		(null_flag_join(node.left_value, status) || null_flag_join(node.right_value, status))
	) {
		// An `if`/`match`/`switch` side sets its flag as it's built: read both
		// sides into temps first.
		const id = ns_tmp_counter++;
		status.code += `({ `;
		const read = (side: BaseNode, name: string) => {
			const type = type_from_value_node(side);
			const flagged = is_nullable_scalar_type(type, status);
			const yields = flagged && yields_null_flag(side);
			const has = flagged && !yields ? build_nullable_has(side, status) : flagged ? "0" : "1";
			status.code += `unsigned char ${name}_has = ${has}; ${c_type(type.name)} ${name} = `;
			const old = status.current_nullable_call_flag;
			status.current_nullable_call_flag = yields ? `${name}_has` : undefined;
			build_node(side, status);
			status.current_nullable_call_flag = old;
			status.code += `; `;
		};
		const l = `_njl_${id}`;
		const r = `_njr_${id}`;
		read(node.left_value, l);
		read(node.right_value, r);
		status.code += `${node.op === "!=" ? "!" : ""}(${l}_has == ${r}_has && (!${l}_has || ${l} == ${r})); })`;
	} else if (
		(node.op === "==" || node.op === "!=") &&
		nullable_scalar_compare(node.left_value, node.right_value, status)
	) {
		// `a == b` with a nullable scalar side compares the null flags too:
		// two nulls are equal, null never equals a value, and the values
		// count only when both are present (a null slot's value is junk/0).
		const flag = (side: BaseNode): string | undefined =>
			is_nullable_scalar_type(type_from_value_node(side), status)
				? build_nullable_has(side, status)
				: undefined;
		const value = (side: BaseNode): string => {
			const saved = begin_code_scratch(status);
			build_node(side, status);
			return end_code_scratch(status, saved);
		};
		const lh = flag(node.left_value);
		const rh = flag(node.right_value);
		const lv = value(node.left_value);
		const rv = value(node.right_value);
		let eq: string;
		if (lh && rh) eq = `(${lh} == ${rh} && (!${lh} || ${lv} == ${rv}))`;
		else eq = `(${(lh ?? rh)!} && ${lv} == ${rv})`;
		status.code += node.op === "==" ? eq : `(!${eq})`;
	} else if (
		(node.op === "==" || node.op === "!=") &&
		enum_with_data_side(node.left_value, node.right_value, status)
	) {
		// `==`/`!=` on an enum with associated data compares the TAG only:
		// the operands are structs (tag + payload union), so a plain `==`
		// would be a struct-vs-struct compare clang rejects. Mirrors `match`,
		// which also discriminates on the tag.
		const enum_node = enum_with_data_side(node.left_value, node.right_value, status)!;
		const left_case = static_enum_case(node.left_value, enum_node, status);
		const right_case = static_enum_case(node.right_value, enum_node, status);
		status.code += `(`;
		if (left_case && right_case) {
			status.code += `${enum_node.name}_${left_case} ${node.op} ${enum_node.name}_${right_case}`;
		} else if (left_case || right_case) {
			const case_name = (left_case ?? right_case)!;
			const value_side = left_case ? node.right_value : node.left_value;
			status.code += `(`;
			build_node(value_side, status);
			status.code += `).tag ${node.op} ${enum_node.name}_${case_name}`;
		} else {
			status.code += `(`;
			build_node(node.left_value, status);
			status.code += `).tag ${node.op} (`;
			build_node(node.right_value, status);
			status.code += `).tag`;
		}
		status.code += `)`;
	} else if (node.operator_func) {
		// Custom operator function call
		const label =
			node.operator_func.mangled_name ||
			`${node.operator_func.struct_name}_${node.operator_func.func_name}`;
		// A string comparison (`a == b`) with a VIEW operand must NOT dispatch
		// to string_eq/strcmp: a view into the middle of a buffer is not
		// NUL-terminated, and its nomen_view struct doesn't fit the char*
		// signature. Compare as slices: equal lengths + equal bytes. An owned
		// operand is measured with strlen for the comparison (no copy).
		const is_string_cmp = node.op === "==" || node.op === "!=";
		if (
			is_string_cmp &&
			node.operator_func.struct_name === "string" &&
			(is_view_value(node.left_value, status) || is_view_value(node.right_value, status))
		) {
			const cmp = `((_a.len == _b.len) && (memcmp(_a.ptr, _b.ptr, _a.len) == 0))${
				node.op === "!=" ? " == 0" : ""
			}`;
			const left_owned = is_owned_heap_temp(node.left_value, status);
			const right_owned = is_owned_heap_temp(node.right_value, status);
			if (left_owned || right_owned) {
				// An owned temp operand (`list.at_or_panic(i) == key`, a
				// `to_uppercase()` result) is viewed for the comparison and
				// then freed: nothing else owns it.
				const id = (status.label_counter = (status.label_counter ?? 0) + 1);
				status.code += `({ `;
				const side = (value: BaseNode, owned: boolean, view: string) => {
					if (owned) {
						const temp = `_cmp_${view}_${id}`;
						status.code += `nomen_string ${temp} = `;
						build_node(value, status);
						status.code += `; nomen_view ${view} = { (void*)${temp}.ptr, ${temp}.len }; `;
					} else {
						status.code += `nomen_view ${view} = `;
						c_view_string_arg(value, status);
						status.code += `; `;
					}
				};
				side(node.left_value, left_owned, "_a");
				side(node.right_value, right_owned, "_b");
				status.code += `unsigned char _cmp_r_${id} = ${cmp}; `;
				if (left_owned) status.code += `free(_cmp__a_${id}.ptr); `;
				if (right_owned) status.code += `free(_cmp__b_${id}.ptr); `;
				status.code += `_cmp_r_${id}; })`;
				return;
			}
			status.code += `({ nomen_view _a = `;
			c_view_string_arg(node.left_value, status);
			status.code += `, _b = `;
			c_view_string_arg(node.right_value, status);
			status.code += `; ${cmp}; })`;
			return;
		}
		// String concat/repeat (`a + b`, `s * n`): if an operand is itself a
		// freshly-allocated heap string temp (a nested string op or a
		// heap-returning call), it is never bound to a variable and would leak
		// once the operator has consumed it. Emit a statement-expression that
		// captures each such temp, runs the operator, frees the temps, and
		// yields the result. Mirrors the aarch64 backend's is_owned_heap_temp
		// spill-and-free. (Builds link with clang, which supports GNU
		// statement expressions.)
		const is_string_op = node.type?.name === "string";
		// A string comparison (`a == b`, dispatched to String's #op_eq /
		// strcmp) with a heap-temp operand leaks the same way: the strdup'd
		// call result is consumed by strcmp and never freed. Spill-and-free
		// those too (result type differs: the op yields bool, not char*).
		const left_temp =
			(is_string_op || is_string_cmp) && is_owned_heap_temp(node.left_value, status);
		const right_temp =
			(is_string_op || is_string_cmp) && is_owned_heap_temp(node.right_value, status);
		if (left_temp || right_temp) {
			const id = (status.label_counter = (status.label_counter ?? 0) + 1);
			const lt = `_ltmp_${id}`;
			const rt = `_rtmp_${id}`;
			const cres = `_cres_${id}`;
			status.code += `({ `;
			status.code += `nomen_string ${lt} = `;
			build_operand(node.left_value, status);
			status.code += `; nomen_string ${rt} = `;
			build_operand(node.right_value, status);
			status.code += `; `;
			if (is_string_op) {
				status.code += `nomen_string ${cres} = ${label}(${lt}, ${rt}); `;
			} else {
				status.code += `int ${cres} = ${label}(${lt}, ${rt}); `;
			}
			if (left_temp) status.code += `free(${lt}.ptr); `;
			if (right_temp) status.code += `free(${rt}.ptr); `;
			// `!=` dispatched to the struct's `eq` (or `==` to `ne`): invert
			// the call result — same as the non-spill path below. Without
			// this, `x != y` with a heap-temp operand evaluated as `==`.
			if (!is_string_op && node.operator_func.invert) {
				status.code += `!${cres}; })`;
			} else {
				status.code += `${cres}; })`;
			}
		} else {
			const is_array_op =
				node.operator_func.struct_name.startsWith("Array") &&
				(type_from_value_node(node.left_value).is_array ||
					type_from_value_node(node.right_value).is_array);
			// `!=` dispatched to a struct's `eq` (or `==` to `ne`): wrap the
			// call result in a logical NOT.
			if (node.operator_func.invert) status.code += `(!`;
			if (is_array_op) {
				status.code += `${label}(`;
				build_array_operand_for_call(node.left_value, status);
				status.code += ", ";
				build_array_operand_for_call(node.right_value, status);
				status.code += ")";
			} else {
				status.code += `${label}(`;
				build_operand(node.left_value, status);
				status.code += ", ";
				build_operand(node.right_value, status);
				status.code += ")";
			}
			if (node.operator_func.invert) status.code += `)`;
		}
	} else {
		build_default_binary(node, status);
	}
}

/**
 * Emit `target += rhs` for a string `target` that owns its bytes, growing them
 * in place. `value` is what is stored: only `target + rhs` qualifies, and
 * nothing is emitted for anything else. `own` makes `target` own its bytes
 * where it might not yet.
 */
export function build_string_append(
	value: BaseNode,
	target: string,
	status: BuildStatus,
	own = "",
): boolean {
	const node = value as OperationNode;
	if (
		node.node_type !== "op" ||
		node.op !== "+" ||
		node.type?.name !== "string" ||
		node.operator_func?.struct_name !== "string"
	)
		return false;
	const saved = begin_code_scratch(status);
	build_operand(node.left_value, status);
	if (end_code_scratch(status, saved) !== target) return false;
	const temp = `_append_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	status.code += `{\nnomen_string ${temp} = `;
	build_operand(node.right_value, status);
	status.code += `;\n${own}${target} = nomen_str_append(${target}, ${temp});\n`;
	if (is_owned_heap_temp(node.right_value, status)) status.code += `free(${temp}.ptr);\n`;
	status.code += `}\n`;
	return true;
}

/**
 * Whether an operand produces a fresh heap string that is safe to free once a
 * string operator has consumed it: a nested string op (`a + b`), a string
 * interpolation, a `*_to_string` call, or a call registered in
 * heap_returning_functions. Variables, literals and arbitrary calls are NOT
 * freed here — they may be static or owned elsewhere. Mirrors the aarch64
 * backend's is_owned_heap_temp.
 */
export function is_owned_heap_temp(
	node: import("../nodes/BaseNode.ts").default,
	status: BuildStatus,
): boolean {
	if (lazy_scope_value(node) && (node as IfElseNode).return_type?.name === "string") return true;
	let check_node = node;
	// A parenthesized operand `("a" + "b")` wraps the inner expression in a
	// grouped node — the classification below keys on node_type, so a
	// grouped owned temp escaped the spill-and-free. Unwrap first (mirrors
	// the aarch64 classifier).
	while (check_node.node_type === "grouped") {
		check_node = (check_node as unknown as { value: import("../nodes/BaseNode.ts").default }).value;
	}
	let target_value: string | undefined;
	let target_type_name: string | undefined;
	let type_name = (check_node as { type?: { name?: string } }).type?.name;
	if (check_node.node_type === "access") {
		const access = check_node as unknown as {
			access?: { node_type?: string; type?: { name?: string }; name?: string };
			target?: { value?: string; type?: { name?: string } };
		};
		if (access.access?.node_type !== "access_func") return false;
		target_value = access.target?.value;
		target_type_name = access.target?.type?.name;
		if (!target_type_name && (check_node as any).target) {
			try {
				target_type_name = type_from_value_node((check_node as any).target)?.name;
			} catch {
				target_type_name = undefined;
			}
		}
		check_node = access.access as unknown as import("../nodes/BaseNode.ts").default;
		// The result type may be recorded on the inner access_func node or on
		// the outer AccessNode — fall back to the latter.
		type_name = access.access?.type?.name || type_name;
	}
	// A borrow-position `to_string()` (STRING_PLAN tranche 3) passes the
	// receiver's pair through — it is a borrow of the caller's string, not an
	// owned temp, so the operator must not free it after consuming it.
	if ((check_node as unknown as { borrow_to_string?: boolean }).borrow_to_string) return false;
	if (type_name !== "string") return false;
	// A call returning `view string` lends bytes it doesn't own (the aarch64
	// classifier's rule): compare it in place, never free it.
	if ((node as { type?: { is_view?: boolean } }).type?.is_view) return false;
	if ((check_node as { type?: { is_view?: boolean } }).type?.is_view) return false;
	if (check_node.node_type === "op") return true;
	if (check_node.node_type === "func_call" || check_node.node_type === "access_func") {
		const raw_name = (check_node as unknown as { name: string }).name;
		const mangled = (check_node as unknown as { mangled_name?: string }).mangled_name || raw_name;
		// A `ref out` callee lends its result: never the operator's to free.
		if (call_returns_borrow(check_node)) return false;
		if (mangled.startsWith("_string_interpolate_")) return true;
		if (mangled.endsWith("_to_string") && mangled !== "string_to_string") return true;
		// A bare `.to_string()` on a non-string target (emitted as
		// `<type>_to_string`) returns a fresh owned heap string; the AST method
		// name lacks the type prefix, so match via the target's type.
		if (raw_name === "to_string" && target_type_name && target_type_name !== "string") return true;
		const heap_set = status.heap_returning_functions;
		if (heap_set?.has(mangled)) return true;
		if (heap_set && target_value && heap_set.has(`${target_value}_${raw_name}`)) return true;
		// A method call `obj.method()` is mangled as `<StructType>_method`
		// (e.g. `Frank_hello`) in heap_returning_functions. The receiver's
		// struct type name lets us reconstruct that mangled name.
		if (heap_set && target_type_name && heap_set.has(`${target_type_name}_${raw_name}`))
			return true;
		// The C backend strdup's EVERY string return (see build_return_node),
		// so any string-returning call produces an owned heap string — even
		// when the mangled name couldn't be matched (e.g. a trait default
		// method resolved as `<Trait>_<method>` rather than
		// `<Struct>_<method>`). The `ref out` borrows were excluded above.
		return true;
	}
	return false;
}

function build_default_binary(node: OperationNode, status: BuildStatus) {
	// Float remainder: C has no `%` for floating types. Lower to the libm
	// `fmod` call — truncated semantics, matching the integer `%` sign
	// rule. `<math.h>` is in the prelude and libm is linked.
	const left_is_float = is_float_type(type_from_value_node(node.left_value)?.name ?? "");
	const right_is_float = is_float_type(type_from_value_node(node.right_value)?.name ?? "");
	if (node.op === "%" && (left_is_float || right_is_float)) {
		status.code += `fmod(`;
		build_node(node.left_value, status);
		status.code += `, `;
		build_node(node.right_value, status);
		status.code += `)`;
		return;
	}
	// Signed 32/64-bit `/` and `%`: MIN / -1 is undefined in C (see the
	// nomen_sdiv helpers in build_root_node) — route through the helper.
	const sdiv = signed_div_helper(node, left_is_float || right_is_float);
	if (sdiv) {
		status.code += `${sdiv}(`;
		build_node(node.left_value, status);
		status.code += `, `;
		build_node(node.right_value, status);
		status.code += `)`;
		return;
	}
	if (build_masked_shift(node, status)) return;
	// Wrap binary operations in parens so C's precedence can't misinterpret
	// them when they're nested as operands of other expressions.
	status.code += `(`;
	build_node(node.left_value, status);
	status.code += ` ${node.op} `;
	if (node.op === "&&" || node.op === "||") {
		record_moves_in_place(status, () => build_node(node.right_value, status));
	} else {
		build_node(node.right_value, status);
	}
	status.code += `)`;
}

/**
 * Integer `<<` / `>>` by a count C doesn't define (SPEC "Integer Overflow";
 * the checker has already masked a narrower operand's count to its width):
 * C leaves a shift by the operand's width or more undefined, and -fwrapv
 * doesn't cover it. The aarch64 backend shifts the 64-bit register by the
 * count modulo 64 (`lsl`/`asr`/`lsr` read its low 6 bits) and narrows the
 * result to the type, so lower it the same way: mask the count, and shift a
 * type narrower than 64 bits as a 64-bit value (unsigned for `<<`, so no
 * signed overflow) before casting back. A literal count C already defines
 * (below 64 for a 64-bit type, below 32 for the narrower types, which C
 * promotes to int) emits the plain shift.
 */
function build_masked_shift(node: OperationNode, status: BuildStatus): boolean {
	if (node.op !== "<<" && node.op !== ">>") return false;
	if (node.operator_func) return false;
	const type = node.type;
	if (!type || type.is_array || type.is_nullable || type.is_pointer || type.is_ref) return false;
	const info = get_built_in_type(type.name);
	if (info?.kind !== "int" || !info.c_type) return false;
	const wide = (info.bits ?? 64) === 64;
	const count = literal_shift_count(node.right_value);
	if (count !== undefined && count >= 0n && count < (wide ? 64n : 32n)) return false;
	if (wide) {
		status.code += `(`;
		build_node(node.left_value, status);
		status.code += ` ${node.op} ((`;
		build_node(node.right_value, status);
		status.code += `) & 63))`;
		return true;
	}
	const wide_type = node.op === ">>" && info.signed ? "long long" : "unsigned long long";
	status.code += `((${info.c_type})((${wide_type})(`;
	build_node(node.left_value, status);
	status.code += `) ${node.op} ((`;
	build_node(node.right_value, status);
	status.code += `) & 63)))`;
	return true;
}

/** An integer literal shift count (through parentheses), or undefined. */
function literal_shift_count(node: BaseNode): bigint | undefined {
	while (node.node_type === "grouped") {
		node = (node as unknown as { value: BaseNode }).value;
	}
	if (node.node_type !== "value") return undefined;
	const value = (node as ValueNode).value;
	if (typeof value !== "string" || !is_int_literal(value)) return undefined;
	return parse_int_literal_bigint(value) ?? undefined;
}

/**
 * The nomen_sdiv/smod helper for a signed integer `/` or `%` whose C
 * arithmetic is 32 or 64 bits wide (`int32` → int, `int`/`int64` → long
 * long), or undefined when plain C division is already defined: unsigned
 * types never overflow, and 8/16-bit operands promote to int (where
 * MIN / -1 fits; the narrowing cast in build_operation_node wraps it).
 */
function signed_div_helper(node: OperationNode, is_float: boolean): string | undefined {
	if (node.op !== "/" && node.op !== "%") return undefined;
	if (is_float || node.operator_func) return undefined;
	const type = node.type;
	if (!type || type.is_array || type.is_nullable || type.is_pointer) return undefined;
	const width = SIGNED_DIV_WIDTH[type.name];
	if (!width) return undefined;
	return `nomen_${node.op === "/" ? "sdiv" : "smod"}${width}`;
}

const SIGNED_DIV_WIDTH: Record<string, string> = { int32: "32", int: "64", int64: "64" };

/** True if one side of an ==/!= is the `null` literal. */
function is_null_comparison(node: OperationNode): boolean {
	const l = node.left_value;
	const r = node.right_value;
	const l_null = l.node_type === "value" && (l as ValueNode).value === "null";
	const r_null = r.node_type === "value" && (r as ValueNode).value === "null";
	return l_null || r_null;
}

function is_nullable_struct_side(node: any, status: BuildStatus): boolean {
	const t = type_from_value_node(node);
	return (
		is_nullable_struct_type(t, status) ||
		is_nullable_scalar_type(t, status) ||
		is_nullable_enum_with_data(t, status)
	);
}

/**
 * Whether `l == r` compares a nullable SCALAR (an lvalue: a variable or a
 * field read — a call result keeps its own one-evaluation lowering) against
 * another nullable scalar or a plain value of the same kind. A `null`
 * literal side is the null test above, not this.
 */
function nullable_scalar_compare(l: BaseNode, r: BaseNode, status: BuildStatus): boolean {
	const is_null = (n: BaseNode) => n.node_type === "value" && (n as ValueNode).value === "null";
	if (is_null(l) || is_null(r)) return false;
	const is_lvalue = (n: BaseNode) =>
		n.node_type === "value" ||
		(n.node_type === "access" && (n as AccessNode).access?.node_type === "access_field");
	const nullable = (n: BaseNode) => {
		const t = type_from_value_node(n);
		return !!t?.is_nullable && t.name !== "string" && is_nullable_scalar_type(t, status);
	};
	const ln = nullable(l);
	const rn = nullable(r);
	if (!ln && !rn) return false;
	return (!ln || is_lvalue(l)) && (!rn || is_lvalue(r));
}

/** Whether `node` is an `if`/`match`/`switch` value that is a nullable scalar. */
function null_flag_join(node: BaseNode, status: BuildStatus): boolean {
	while (node.node_type === "grouped") node = (node as GroupedNode).value;
	return is_branch_expression(node) && is_nullable_scalar_type(type_from_value_node(node), status);
}

/**
 * Whether `node` writes its null flag to `current_nullable_call_flag` as it's
 * built: a call, or an `if`/`match`/`switch` value.
 */
function yields_null_flag(node: BaseNode): boolean {
	while (node.node_type === "grouped") node = (node as GroupedNode).value;
	return is_call_expression(node) || is_branch_expression(node);
}

/**
 * Build the companion `_has` flag expression for a nullable-struct or
 * nullable-scalar lvalue by building the lvalue's C expression and appending
 * `_has`. This works because every such lvalue (a bare variable or a
 * `.field`/`->field` access) ends in an identifier.
 *
 * Special case: a nullable PARAMETER (`T? p` — struct or scalar) lowers to
 * TWO C parameters (`T *p, unsigned char p_has` for structs; `T p, unsigned
 * char p_has` for scalars). The flag lives in a sibling parameter named
 * `<pname>_has`, not derived from the value parameter. Detect this case and
 * emit the bare `<pname>_has` identifier — building the lvalue and appending
 * `_has` would give the syntactically wrong `(*p)_has` / `p_has` misread.
 */
export function build_nullable_has(node: any, status: BuildStatus): string {
	while (node.node_type === "grouped") node = node.value;
	const trait_lvalues = trait_field_flag_lvalues(node, status);
	if (trait_lvalues) return trait_lvalues.has;
	if (node.node_type === "value") {
		const name = node.value;
		// A nullable parameter's flag is the sibling `<pname>_has` C
		// parameter (not the value's).
		if (
			status.function_ref_params?.has(name) &&
			(is_nullable_struct_type(node.type, status) || is_nullable_scalar_type(node.type, status))
		) {
			return has_flag_name(c_function_name(name));
		}
		// A nullable LOCAL's flag is the sibling `<name>_has` C variable
		// emitted in build_declaration_node.
		if (is_nullable_struct_type(node.type, status) || is_nullable_scalar_type(node.type, status)) {
			return has_flag_name(c_function_name(name));
		}
	}
	const saved = begin_code_scratch(status);
	build_node(node, status);
	const expr = end_code_scratch(status, saved);
	return `${expr}_has`;
}

function build_operand(node: any, status: BuildStatus) {
	const param_type = type_from_value_node(node);
	// A `view string` operand of a string operator (`"a" + name`): the
	// operator takes `nomen_string`, so widen the view's (ptr, len) pair —
	// a borrow, which the operator only reads.
	if (param_type?.name === "string" && param_type.is_view && !param_type.is_array) {
		const id = (status.label_counter = (status.label_counter ?? 0) + 1);
		status.code += `({ nomen_view _vw_${id} = `;
		build_node(node, status);
		status.code += `; (nomen_string){ (char*)_vw_${id}.ptr, _vw_${id}.len }; })`;
		return;
	}
	const is_struct =
		structs_named(status.structs, param_type.name).find((s) => !s.is_simple_type) ||
		status.traits.find((t) => t.name === param_type.name);
	if (!is_struct) {
		build_node(node, status);
		return;
	}
	// Struct/trait operands are passed by address. Only a genuine C lvalue can
	// be addressed directly: a variable or a FIELD access. A method-call result
	// (`self.slots.load(idx)`, a heap `Array<T>` mono `.at(i)`) is an RVALUE
	// struct in C — `&<call>` is invalid ("cannot take the address of an
	// rvalue"), so materialize it into a temporary first: a one-element
	// compound-literal array, which decays to a pointer and lives until the
	// end of the enclosing block. (A statement-expression's `&tmp` would
	// dangle: the temp dies with the `({ })`, and an optimized `==` operand
	// read a reused stack slot — a `Set<K>` of value structs kept duplicates.)
	// Only the C backend needs this: the aarch64 struct value convention
	// hands a call result back as its address already.
	// Everything else — a fresh constructor, an arithmetic result, a cast, or
	// any method call — is likewise materialized.
	const is_field_access =
		node.node_type === "access" && (node as AccessNode).access?.node_type === "access_field";
	const is_lvalue =
		node.node_type === "value" || node.node_type === "access_field" || is_field_access;
	if (is_lvalue) {
		status.code += `&`;
		build_node(node, status);
	} else {
		const tag = param_type.name;
		status.code += `(${tag}[1]){ `;
		build_node(node, status);
		status.code += ` }`;
	}
}

/**
 * Build an operand for an Array operator call. Stack arrays and inline array
 * literals are wrapped in a temporary `struct Array_int` header so the
 * monomorphized C function receives a proper `struct Array_int*` pointer.
 * Heap arrays (already `struct Array_int*`) are passed by address as usual.
 */
function build_array_operand_for_call(node: any, status: BuildStatus) {
	const param_type = type_from_value_node(node);
	const is_heap_array =
		node.node_type === "value" && status.heap_array_vars?.has((node as ValueNode).value);
	if (is_heap_array) {
		build_operand(node, status);
		return;
	}
	const is_stack_array =
		param_type.is_array &&
		node.node_type === "value" &&
		!status.heap_array_vars?.has((node as ValueNode).value);
	const is_inline_literal = node.node_type === "array";
	if (!is_stack_array && !is_inline_literal) {
		build_operand(node, status);
		return;
	}
	const elem_c_type = c_type(param_type.name);
	let length: string;
	if (is_stack_array) {
		length = status.stack_array_lengths?.get((node as ValueNode).value) || "1";
	} else {
		length = String((node as ArrayValuesNode).values.length);
	}
	// Fallback: use compile-time type length if available
	if (length === "1" && param_type.length) {
		const saved = begin_code_scratch(status);
		build_node(param_type.length, status);
		length = end_code_scratch(status, saved);
	}
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const wrap = `_arrwrap_${id}`;
	status.code += `({ struct { struct Array_int _h; ${elem_c_type} _d[${length}]; } ${wrap}; `;
	status.code += `${wrap}._h._vt = 0; ${wrap}._h.length = ${length}; `;
	if (is_stack_array) {
		status.code += `memcpy(${wrap}._d, ${c_function_name((node as ValueNode).value)}, ${length} * sizeof(${elem_c_type})); `;
	} else {
		const values = (node as ArrayValuesNode).values;
		for (let i = 0; i < values.length; i++) {
			status.code += `${wrap}._d[${i}] = `;
			build_node(values[i], status);
			status.code += `; `;
		}
	}
	status.code += `(struct Array_int*)&${wrap}; })`;
}

let ns_tmp_counter = 0;
export function reset_ns_tmp_counter() {
	ns_tmp_counter = 0;
}
