import emit_field_overrides, {
	has_field_overrides,
	hoist_field_overrides,
} from "../build/emit_field_overrides.ts";
import branching_join, {
	branch_values_all_non_null,
	is_branch_expression,
	referenced_type,
	uniform_branch_conformer,
} from "../build_common/branching_join.ts";
import {
	call_may_read_old_value,
	is_normalized_struct_call,
} from "../build_common/call_init_string_fields.ts";
import record_ctor_heap_default_fields from "../build_common/ctor_heap_default_fields.ts";
import { override_displaced_string_fields } from "../build_common/ctor_return_owned.ts";
import {
	enum_payload_destroy_struct,
	has_destroy,
	is_trait_field_type,
	struct_needs_auto_destroy,
	struct_needs_destroy,
} from "../build_common/destroy_analysis.ts";
import { direct_string_fields, owns_strings_uniformly } from "../build_common/has_string_fields.ts";
import { claim_init_default_seed_reclaim } from "../build_common/init_computed_seeds.ts";
import is_fresh_copy_call from "../build_common/is_fresh_copy_call.ts";
import {
	mono_struct_name,
	mono_type_name,
	resolve_struct_type,
} from "../build_common/mono_name.ts";
import { moved_enum_swap } from "../build_common/moved_enum.ts";
import { has_null_chain } from "../build_common/null_chain.ts";
import { call_result_type, is_nullable_scalar_type } from "../build_common/nullable_scalar.ts";
import { has_flag_name, is_nullable_struct_type } from "../build_common/nullable_struct.ts";
import {
	call_returns_borrow,
	drop_taken_temp,
	is_string_borrow,
	value_is_owned_string,
} from "../build_common/string_return_analysis.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { trait_slot } from "../build_common/trait_slots.ts";
import { tuple_local_owned_fields, tuple_store_copies } from "../build_common/tuple_join_copies.ts";
import variable_type from "../build_common/variable_type.ts";
import { move_on_last_use_enabled } from "../check/utils/last_use.ts";
import type { NirExpr } from "../nir/nir.ts";
import AccessFieldNode from "../nodes/AccessFieldNode.ts";
import AccessFunctionCallNode from "../nodes/AccessFunctionCallNode.ts";
import AccessNode from "../nodes/AccessNode.ts";
import AnonStructNode from "../nodes/AnonStructNode.ts";
import type ArrayValuesNode from "../nodes/ArrayValuesNode.ts";
import AssignmentNode from "../nodes/AssignmentNode.ts";
import type BaseNode from "../nodes/BaseNode.ts";
import { child_nodes } from "../nodes/child_nodes.ts";
import DeclarationNode, { owns_its_closures } from "../nodes/DeclarationNode.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import IndexNode from "../nodes/IndexNode.ts";
import type OperationNode from "../nodes/OperationNode.ts";
import type ReturningNode from "../nodes/ReturningNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { build_vtable_target } from "./build_access_node.ts";
import build_array_values_node from "./build_array_values_node.ts";
import {
	emit_heap_array_field_free,
	emit_struct_destroys,
	release_recorded_string_fields,
	struct_needs_destroy_by_name,
} from "./build_auto_free.ts";
import { closure_registrations } from "./build_declaration_node.ts";
import build_node from "./build_node.ts";
import { build_string_append, is_owned_heap_temp } from "./build_operation_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import { emit_expr_from_nir } from "./emit_nir.ts";
import c_function_name from "./utils/c_function_name.ts";
import {
	find_decl_in_c_scopes,
	mark_struct_moved,
	splice_decl_from_c_scopes,
} from "./utils/c_scope.ts";
import c_type from "./utils/c_type.ts";
import { closure_dispose_arm } from "./utils/closure.ts";
import { begin_code_scratch, end_code_scratch } from "./utils/code_scratch.ts";
import { heap_array_ref_arg } from "./utils/decaying_array_arg.ts";
import emit_allocations from "./utils/emit_allocations.ts";
import { emit_string_global_store } from "./utils/string_global.ts";
import { struct_global_named } from "./utils/struct_global.ts";
import { try_emit_boxed_trait_arg_c } from "./utils/trait_box.ts";
import {
	trait_array_field_lvalue,
	trait_field_c_type,
	trait_field_flag_lvalues,
} from "./utils/trait_field_lvalue.ts";
import type_from_value_node from "./utils/type_from_value_node.ts";
import { c_materialize_view_string, c_view_string_arg, is_view_value } from "./utils/view_value.ts";

let string_field_counter = 0;

/** Per-build reset: builds must be deterministic per process (the NIR
 *  byte-identity tests build the same program twice). */
export function reset_string_field_counter() {
	string_field_counter = 0;
}

/**
 * Emit an assignment RHS. Under NIR-driven emission the lowered `NirExpr`
 * rides in and descends through `emit_expr_from_nir` (the expression seam);
 * without one — or if the lowered expr doesn't carry this exact AST node
 * (from_ast is 1:1, so that can't happen) — it is exactly the historical
 * `build_node(rhs)`. Every semantic decision (reclamation, aliasing, mv
 * marks, strdup rules, swap marshalling) stays on the AST node in the
 * builder.
 */
function emit_rhs_value(rhs: BaseNode, nir: NirExpr | null | undefined, status: BuildStatus): void {
	if (nir && nir.node === rhs) {
		emit_expr_from_nir(nir, status);
		return;
	}
	build_node(rhs, status);
}

/** `ref` struct param stores whose displaced value is destroyed AFTER the
 * store (the RHS reads the param), so the re-entry skips the early destroy. */
const displaced_after = new WeakSet<AssignmentNode>();

/**
 * Reassigning a func-typed local (`g = make_adder(2)`, `g = (x) => ...`)
 * displaces the closure it held: park the old descriptor ahead of the store
 * and free it, if it was an owned (capturing) one, at the statement boundary
 * — after the store, since the new value may call through the old.
 */
export default function build_assignment_node(
	node: AssignmentNode,
	status: BuildStatus,
	nir_rhs?: NirExpr | null,
	nir_swap?: NirExpr | null,
) {
	const swap_store = moved_enum_swap({ value: node.right_value, swap: node.swap }, status);
	if (swap_store) {
		build_assignment_node(
			new AssignmentNode(node.start, node.left_value, node.right_value),
			status,
		);
		status.code += ";\n";
		build_assignment_node(swap_store, status);
		status.code += ";\n";
		return;
	}
	drop_taken_temp(node.right_value, status);
	const name =
		node.left_value.node_type === "value" ? (node.left_value as ValueNode).value : undefined;
	const same_source =
		node.right_value.node_type === "value" && (node.right_value as ValueNode).value === name;
	const decl_node = node.closure_decl;
	const registration = decl_node ? closure_registrations.get(decl_node) : undefined;
	if (
		!name ||
		node.operator ||
		node.swap ||
		same_source ||
		!decl_node?.closure_owner ||
		!registration
	) {
		build_assignment_inner(node, status, nir_rhs, nir_swap);
		return;
	}
	const flag = registration.decl.closure_owned_flag;
	const set_flag = flag ? `${flag} = ${node.closure_rhs_owned ? 1 : 0};` : undefined;
	const hit = find_decl_in_c_scopes(status, name);
	status.pending_mv_owns_sets ??= [];
	if (!hit || hit.frame[hit.index] !== registration.decl) {
		// Its closure was moved out (the registration was spliced away): the
		// old value is someone else's. The new one is the local's to free —
		// unless this store is in a nested block, whose run can't be known
		// at scope exit.
		build_assignment_inner(node, status, nir_rhs, nir_swap);
		if (registration.frame === status.scoped_declarations) {
			registration.frame.push(registration.decl);
			if (set_flag) status.pending_mv_owns_sets!.push(set_flag);
		}
		return;
	}
	if (!flag && !owns_its_closures(decl_node)) {
		build_assignment_inner(node, status, nir_rhs, nir_swap);
		return;
	}
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const parked = `_displaced_closure_${id}`;
	status.code += `struct nomen_closure *${parked} = ${name};\n`;
	let guard = parked;
	if (flag) {
		status.code += `unsigned char _displaced_owned_${id} = ${flag};\n`;
		guard = `_displaced_owned_${id} && ${parked}`;
	}
	build_assignment_inner(node, status, nir_rhs, nir_swap);
	if (set_flag) status.pending_mv_owns_sets!.push(set_flag);
	status.pending_mv_owns_sets!.push(`if (${guard}) { ${closure_dispose_arm(parked)} }`);
}

function build_assignment_inner(
	node: AssignmentNode,
	status: BuildStatus,
	nir_rhs?: NirExpr | null,
	nir_swap?: NirExpr | null,
) {
	// A root `var string` global: the owns-flag store (string_global.ts).
	if (
		node.left_value.node_type === "value" &&
		!node.operator &&
		!node.swap &&
		status.string_globals?.has((node.left_value as ValueNode).value) &&
		!status.scoped_declarations?.some(
			(d) => d.name === (node.left_value as ValueNode).value && !d.is_module_init,
		)
	) {
		emit_string_global_store((node.left_value as ValueNode).value, node.right_value, status, (v) =>
			emit_rhs_value(v, nir_rhs, status),
		);
		return;
	}
	// A whole-array store into a `ref T[N]` parameter (`o = gf()`, `o = [..]`,
	// `o = src`): the parameter is the caller's element pointer, so copy the
	// new elements through it.
	if (emit_ref_fixed_array_store(node, status)) return;
	// An owned heap `Array<T>` local store (`x = ys.copy()`, `x = mv ys`,
	// `x = null`): build the new buffer first (it may read `x`), free the
	// displaced one (null-guarded), then store.
	if (node.heap_array_local_store) {
		const lhs_name = (node.left_value as ValueNode).value;
		const lhs_type = type_from_value_node(node.left_value);
		const cleared = release_moved_heap_array(node.right_value, status);
		const id = (status.label_counter = (status.label_counter ?? 0) + 1);
		const temp = `_hal_${id}`;
		if (is_branch_expression(node.right_value)) {
			// A branch is a C statement: its arms store into the temp.
			status.code += `{ __typeof__(${c_function_name(lhs_name)}) ${temp} = NULL;\n`;
			const old_return_assign = status.return_assign;
			status.return_assign = temp;
			build_node(node.right_value, status);
			status.return_assign = old_return_assign;
			status.code += `;\n`;
		} else {
			status.code += `{ __typeof__(${c_function_name(lhs_name)}) ${temp} = `;
			emit_rhs_value(node.right_value, nir_rhs, status);
			status.code += `;\n`;
		}
		if (lhs_type) emit_heap_array_field_free(status, lhs_type, c_function_name(lhs_name));
		status.code += `${c_function_name(lhs_name)} = ${temp};\n}\n`;
		if (cleared) status.code += `${cleared} = NULL;\n`;
		if (!status.c_field_override_depth) status.c_stmt_ends_block = true;
		return;
	}
	if (emit_owned_tuple_store(node, status, nir_rhs)) return;
	// Evaluate override values into temporaries before the base lands in the
	// destination, so an override reading the destination (`m = [ .. x,
	// node_type = m.node_type ]`) sees the pre-assignment value.
	hoist_field_overrides(
		node.right_value,
		build_node,
		status,
		";\n",
		node.left_value.node_type === "value" ? (node.left_value as ValueNode).value : undefined,
	);
	// `x += if …`: the branch is a C statement, so it fills a temp first.
	if (node.operator && is_branch_expression(node.right_value)) {
		const type = (node.right_value as unknown as ReturningNode).return_type;
		const join = type?.name ? branching_join(type, status) : undefined;
		if (join && join.kind !== "string") {
			const temp = `_compound_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			status.code += `${c_type(join.mono_name)} ${temp};\n`;
			const old_return_assign = status.return_assign;
			status.return_assign = temp;
			build_node(node.right_value, status);
			status.return_assign = old_return_assign;
			const value = new ValueNode(node.right_value.start, temp, type);
			build_assignment_node(
				new AssignmentNode(node.start, node.left_value, value, node.operator),
				status,
			);
			return;
		}
	}
	if (build_branch_into_ref(node, status)) return;
	// Assignment-position branching RHS (`x = match/switch/if …` — try/catch
	// desugars to a match). A branch expression lowers to a C `switch`
	// STATEMENT — `n = switch (...) {…}` is invalid C, exactly the disease
	// commit c7bc1d75 fixed for string locals.
	//
	// Word-sized locals (scalars, simple enum tags, function values) join
	// into a temp and store directly — scalars carry no ownership.
	// Struct-kind locals (value struct, enum-with-data, generic mono) and
	// mv-struct (class-like handle) locals join into a temp too, then the
	// assignment RE-RUNS as `x = mv <temp>`: the existing mv-donor
	// reassignment paths own the displaced reclaim and the store, and the
	// temp has no scope-exit cleanup to suppress. (String locals keep their
	// dedicated arm below — it owns the mv move-in; string fields join
	// inside the field-store arm.)
	if (
		!node.operator &&
		is_branch_expression(node.right_value) &&
		node.left_value.node_type === "value"
	) {
		const lhs_name = (node.left_value as ValueNode).value;
		const lhs_hit = find_decl_in_c_scopes(status, lhs_name);
		const join_type =
			(lhs_hit && lhs_hit.frame[lhs_hit.index]?.type) ?? variable_type(lhs_name, status);
		const join = join_type ? branching_join(join_type, status) : undefined;
		if (join_type && join && join.kind !== "string") {
			const temp = `_reassign_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			// The temp's C spelling: the struct TAG for value structs,
			// enum-with-data blobs and container monos; a POINTER for mv
			// (class-like) handles; the typedef for scalars/simple enums.
			const join_struct = structs_named(status.structs, join.mono_name).find(
				(s) => !s.is_simple_type,
			);
			const c_spell = join_struct
				? join_struct.is_class
					? `struct ${join.mono_name}*`
					: `struct ${join.mono_name}`
				: c_type(join.mono_name);
			status.code += `${c_spell} ${temp};\n`;
			const old_return_assign = status.return_assign;
			const old_join_owned = status.join_needs_owned_string;
			const old_tuple_join = status.tuple_join_owned;
			// A tuple local that owns its strings: each arm copies what its
			// value doesn't hand over, so the temp owns every field.
			const tuple_fields = owned_tuple_local(lhs_name, status);
			if (tuple_fields) status.tuple_join_owned = { target: temp, fields: tuple_fields };
			status.return_assign = temp;
			build_node(node.right_value, status);
			status.tuple_join_owned = old_tuple_join;
			status.join_needs_owned_string = old_join_owned;
			status.return_assign = old_return_assign;
			if (join_struct) {
				const donor = new ValueNode(node.right_value.start, temp, new Type(join.mono_name));
				donor.is_moved = true;
				if (tuple_fields) donor.moves_payload = true;
				build_assignment_node(new AssignmentNode(node.start, node.left_value, donor), status);
				return;
			}
			status.code += `${c_function_name(lhs_name)} = ${temp};\n`;
			return;
		}
	}
	// Scalar/enum FIELD and index-TARGET destinations (`obj.count = match …`,
	// `xs[i] = match …`): capture the lvalue text once, join into a temp,
	// then store the temp through the captured lvalue. (Value-struct fields
	// join inside their dedicated arm below; mv-struct fields keep the
	// historical lowering — the deferred class-field reclamation does not
	// compose with a temp store yet.)
	if (
		!node.operator &&
		is_branch_expression(node.right_value) &&
		(node.left_value.node_type === "access" || node.left_value.node_type === "index")
	) {
		const dest_type =
			node.left_value.node_type === "access"
				? (node.left_value as AccessNode).access.type
				: (node.left_value as IndexNode).type;
		const join = branching_join(dest_type, status);
		const dest_struct =
			join && join.kind === "word"
				? structs_named(status.structs, join.mono_name).find((s) => !s.is_simple_type)
				: undefined;
		if (join && join.kind === "word" && !dest_struct) {
			const temp = `_reassign_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			const lhs_expr = capture_build(node.left_value, status);
			status.code += `${c_type(join.mono_name)} ${temp};\n`;
			const old_return_assign = status.return_assign;
			status.return_assign = temp;
			build_node(node.right_value, status);
			status.return_assign = old_return_assign;
			status.code += `${lhs_expr} = ${temp};\n`;
			return;
		}
	}
	// Assignment to a nullable struct slot or nullable scalar slot (local var
	// or struct field): write the value (if non-null) and update the
	// companion `<slot>_has` flag.
	const lhs_nullable_type = lhs_nullable_struct_type(node, status);
	if (!node.operator && lhs_nullable_type) {
		// Through a trait-typed value the field and its flag are reached by
		// address (utils/trait_field_lvalue.ts).
		const trait_lvalues = trait_field_flag_lvalues(node.left_value, status);
		const lhs_expr = trait_lvalues?.value ?? capture_build(node.left_value, status);
		const flag = trait_lvalues?.has ?? `${lhs_expr}_has`;
		const rhs_is_null =
			node.right_value.node_type === "value" && (node.right_value as ValueNode).value === "null";
		// The slot may currently hold a value whose recorded heap string
		// fields are owned by it. Free them before the store overwrites the
		// only pointers to them, guarded on the flag — a null slot's value
		// bytes are stale garbage. A same-variable RHS (`p = p`) aliases the
		// old value and must not be reclaimed. The records are then
		// retargeted for the new value: only a normalized nullable-returning
		// call re-establishes uniform heap ownership; null, constructors
		// (rodata borrows) and variable copies own nothing — the same rule
		// the declaration path uses to decide whether to record. (Locals
		// only: nested slot records have their owner's tracking.)
		const lhs_is_local = node.left_value.node_type === "value";
		const lhs_name = lhs_is_local ? (node.left_value as ValueNode).value : "";
		const rhs_is_same_var =
			lhs_is_local &&
			node.right_value.node_type === "value" &&
			(node.right_value as ValueNode).value === lhs_name;
		const decl = lhs_is_local
			? status.scoped_declarations.find((d) => d.name === lhs_name)
			: undefined;
		const type_name = decl?.type?.name || "";
		const slot_type = lhs_is_local
			? variable_type(lhs_name, status)
			: (node.left_value as AccessNode).access.type;
		const slot_struct_name = slot_type?.name
			? slot_type.type_args?.length
				? mono_type_name(slot_type)
				: slot_type.name
			: "";
		const slot_struct = slot_struct_name
			? structs_named(status.structs, slot_struct_name).find((s) => !s.is_simple_type)
			: undefined;
		let destroy_after = "";
		// A displaced OWNING value (the slot's struct has a destroy) ends its
		// life at this assignment — destroy it (flag-guarded) before the new
		// value/null lands. The scope-exit destroy only sees the slot's FINAL
		// state, so without this every displaced value in a loop
		// (`a = Box(i)`) or a `f = null` store leaked. (The aarch64 backend's
		// emit_displaced_destroy is the mirror.)
		if (
			!rhs_is_same_var &&
			!node.displaced_is_alias &&
			!is_nullable_scalar_type(slot_type, status)
		) {
			if (slot_struct && struct_needs_destroy(slot_struct, status)) {
				if (call_may_read_old_value(node.right_value)) {
					// The call may read the old value: destroy its bytes after the store.
					const kept = `_displaced_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
					status.code += `struct ${slot_struct_name} ${kept} = ${lhs_expr};\n`;
					status.code += `unsigned char ${kept}_has = ${flag};\n`;
					destroy_after = `;\nif (${kept}_has) { ${slot_struct_name}_destroy(&${kept}); }`;
				} else {
					status.code += `if (${flag}) { ${slot_struct_name}_destroy(&${lhs_expr}); }\n`;
				}
			}
		}
		// STRUCT_PLAN_3 B1 cutover: an OWNING slot's records are obsolete —
		// the displaced `<T>_destroy` above reclaims the old value and the
		// scope-exit destroy reclaims the final one unconditionally; record
		// frees here would double-fire with the displaced destroy, and
		// re-recording after a normalized call would hand the scope-exit
		// B1 drop a stale set (harmless) — but the frees would not be. The
		// record path stays for NON-mv slots (their strings may be rodata
		// borrows tracked per-assignment).
		const slot_owns_strings_uniformly =
			!!slot_struct && !slot_struct.is_class && owns_strings_uniformly(slot_struct);
		if (lhs_is_local && !rhs_is_same_var && type_name && !slot_owns_strings_uniformly) {
			const prefix = `${lhs_name}.`;
			const recorded = status.heap_string_fields
				? Array.from(status.heap_string_fields).filter((k) => k.startsWith(prefix))
				: [];
			if (recorded.length > 0) {
				const free_fn = status.audit ? "nomen_free_wrap" : "free";
				const frees = recorded.map((k) => {
					const dot = k.indexOf(".");
					return `${free_fn}(${lhs_expr}.${k.slice(dot + 1)}.ptr)`;
				});
				status.code += `if (${flag}) { ${frees.join("; ")}; }\n`;
				for (const k of recorded) {
					status.heap_string_fields!.delete(k);
				}
			}
			if (!rhs_is_null && is_normalized_struct_call(node.right_value, status)) {
				const struct = structs_named(status.structs, type_name).find(
					(s) => !s.is_simple_type && !s.is_class,
				);
				if (struct) {
					if (!status.heap_string_fields) status.heap_string_fields = new Set();
					for (const field of direct_string_fields(struct)) {
						status.heap_string_fields.add(`${lhs_name}.${field.name}`);
					}
				}
			}
		}
		// A `mv` RHS transfers ownership to the slot: the donor's bytes were
		// shallow-copied, so its scope-exit destroy must be suppressed — it
		// would free the state the slot now owns (the capture walker's
		// displaced destroy made the aliasing observable). Mirrors aarch64's
		// mark_moved_if_struct in the nullable fall-through.
		if (
			!rhs_is_null &&
			node.right_value.node_type === "value" &&
			(node.right_value as ValueNode).is_moved
		) {
			const donor = (node.right_value as ValueNode).value;
			const hit = find_decl_in_c_scopes(status, donor);
			const mark_moved = hit && mark_struct_moved(hit.frame[hit.index], status);
			if (mark_moved) {
				(status.pending_mv_owns_sets ??= []).push(mark_moved);
			} else {
				(status.moved ??= new Set()).add(donor);
			}
		}
		if (rhs_is_null) {
			status.code += `${flag} = 0`;
		} else {
			// A nullable-returning CALL forwards `&<flag>` as the hidden
			// `_ret_has` out-parameter, so the callee writes the REAL
			// null/non-null bit (a null result must land as null) — the
			// hardcoded `= 1` below is only for values that are NOT already
			// nullable. A nullable VARIABLE/FIELD RHS forwards its own flag.
			// A nullable CHAIN RHS (`s = p?.score`) uses the same protocol:
			// the chain's statement-expression writes the flag from its own
			// hop tests.
			const call_ret = call_result_type(node.right_value);
			const value_is_nullable_call =
				(!!call_ret &&
					(is_nullable_struct_type(call_ret, status) ||
						is_nullable_scalar_type(call_ret, status))) ||
				has_null_chain(node.right_value);
			if (value_is_nullable_call) {
				const old = status.current_nullable_call_flag;
				status.current_nullable_call_flag = flag;
				status.code += `${lhs_expr} = `;
				emit_rhs_value(node.right_value, nir_rhs, status);
				status.current_nullable_call_flag = old;
			} else if (is_branch_expression(node.right_value)) {
				// A branching RHS (`n = match … { … }` on an `int?` slot)
				// joins into a temp — a C `switch` statement cannot ride in
				// expression position. A uniformly non-null arm set joins the
				// value and the flag lands as 1; a nullable-typed arm set
				// joins PER-ARM: each arm stores the value into the temp AND
				// its own null-ness into the slot's flag (build_let_node's
				// return_assign_flag path) — a `null` arm lands as a dropped
				// flag, a nullable variable arm forwards its own `_has`, a
				// non-nullable arm lands as 1.
				const all_non_null = branch_values_all_non_null(node.right_value, type_from_value_node);
				const temp = `_reassign_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
				const join_c = slot_struct
					? `struct ${slot_struct_name}`
					: c_type(slot_type?.name || "int");
				status.code += `${join_c} ${temp};\n`;
				const old_return_assign = status.return_assign;
				const old_flag = status.return_assign_flag;
				status.return_assign = temp;
				if (!all_non_null) status.return_assign_flag = flag;
				build_node(node.right_value, status);
				status.return_assign_flag = old_flag;
				status.return_assign = old_return_assign;
				status.code += `${lhs_expr} = ${temp}`;
				if (all_non_null) status.code += `;\n${flag} = 1`;
			} else {
				const rhs_flag = nullable_value_flag_expr(node.right_value, status);
				status.code += `${lhs_expr} = `;
				emit_rhs_value(node.right_value, nir_rhs, status);
				status.code += `;\n${flag} = ${rhs_flag ?? "1"}`;
			}
		}
		status.code += destroy_after;
		return;
	}

	// A write INTO a trait-declared field (`l.pos.x = …`, where `pos` is
	// declared by `l`'s trait): the field is only reachable by value through
	// the conformer's accessors, so copy it out, write the copy, and store it
	// back through the setter.
	const trait_hop = inner_trait_field_hop(node.left_value, status);
	if (trait_hop) {
		const { hop, parent } = trait_hop;
		const hop_type = (hop.access as AccessFieldNode).type!;
		const id = (status.label_counter = (status.label_counter ?? 0) + 1);
		const temp = `_tfw_${id}`;
		const temp_c_type = structs_named(status.structs, hop_type.name).some((s) => !s.is_simple_type)
			? `struct ${hop_type.name}`
			: c_type(hop_type.name);
		status.code += `{ ${temp_c_type} ${temp} = `;
		build_node(hop, status);
		status.code += `;\n`;
		const temp_value = new ValueNode(hop.start, temp);
		temp_value.type = hop_type;
		parent.target = temp_value;
		try {
			build_assignment_inner(node, status, nir_rhs, undefined);
		} finally {
			parent.target = hop;
		}
		status.code += `;\n`;
		build_assignment_inner(
			new AssignmentNode(node.start, hop, temp_value),
			status,
			undefined,
			undefined,
		);
		status.code += `; }`;
		return;
	}

	// Check whether this is an access of a field from a trait rather than a concrete type
	if (node.left_value.node_type === "access") {
		const accessNode = node.left_value as AccessNode;
		const target_is_trait_chain =
			accessNode.target.node_type === "value" ||
			(accessNode.target.node_type === "access" &&
				(accessNode.target as AccessNode).access.node_type === "access_field");
		if (target_is_trait_chain && accessNode.access.node_type === "access_field") {
			const traitName = type_from_value_node(accessNode.target).name;
			const trait = status.traits.find((t) => t.name === traitName);
			// An array field is an lvalue (trait_array_field_lvalue): its
			// store is the concrete one, below.
			if (trait && !trait_array_field_lvalue(accessNode, status)) {
				const traitField = trait.fields.find((f) => f.name == accessNode.access.name)!;
				const field_is_trait = is_trait_field_type(traitField.type, status);
				const type = trait_field_c_type(traitField.type, status);
				const cast = `(void (*)(void *, ${type}))`;
				// A trait-declared `string` field whose EVERY known conformer is
				// class/owning has dup-and-reclaim setters (see
				// build_struct_functions' accessor generation): the setter takes
				// a BORROW and strdups internally, so a FRESH heap RHS is left
				// unowned after the call — capture it in a temp and free it
				// once the setter has copied it. (A mixed conformer set keeps
				// the plain call: a non-owning conformer's setter raw-stores,
				// and freeing the RHS would hand its field a dangling pair —
				// the documented value-struct trait-field corner.)
				const free_after_set =
					traitField.type.name === "string" &&
					!traitField.type.is_view &&
					!traitField.type.is_array &&
					status.structs.some((s) => s.traits.includes(traitName)) &&
					status.structs
						.filter((s) => s.traits.includes(traitName))
						.every((s) => s.is_class || owns_strings_uniformly(s));
				// The vtable lives at offset 0 of the struct, so _get_trait_func
				// and the accessor both need a POINTER to the receiver. Use
				// build_vtable_target so a value-struct trait-typed local is
				// passed as `&p` (a ref/class/trait param is already a pointer).
				let set_rhs_free_temp: string | undefined;
				let set_rhs_text: string | undefined;
				if (free_after_set) {
					// Build the RHS into a scratch buffer first; only a FRESH
					// owned result is left unowned by the dup'ing setter and
					// needs the post-call free: a call's result, or a
					// concatenation (`x.label += s` arrives as `x.label + s`).
					// A literal or borrow rides the plain call.
					const rhs = node.right_value;
					const rhs_is_fresh_owned =
						rhs.node_type === "op" ? (rhs as OperationNode).op === "+" : value_is_owned_string(rhs);
					if (rhs_is_fresh_owned) {
						const saved_scratch = begin_code_scratch(status);
						emit_rhs_value(node.right_value, nir_rhs, status);
						set_rhs_text = end_code_scratch(status, saved_scratch);
						const id = (status.label_counter = (status.label_counter ?? 0) + 1);
						set_rhs_free_temp = `_tfs_${id}`;
						status.code += `({ nomen_string ${set_rhs_free_temp} = ${set_rhs_text}; `;
					}
				}
				status.code += `(${cast}_get_trait_func((void *)`;
				build_vtable_target(accessNode.target, status);
				const traitIndex = trait_slot(status, trait);
				const fieldIndex = trait.functions.length + trait.fields.indexOf(traitField) * 2 + 1;
				status.code += `, ${traitIndex}, ${fieldIndex}))(`;
				build_vtable_target(accessNode.target, status);
				status.code += `, `;
				if (node.operator && !field_is_trait && traitField.type.name !== "string") {
					// A compound store (`c.count += 1`): read through the getter.
					const saved_read = begin_code_scratch(status);
					build_node(node.left_value, status);
					const read = end_code_scratch(status, saved_read);
					status.code += `(${read}) ${node.operator.slice(0, -1)} (`;
					emit_rhs_value(node.right_value, nir_rhs, status);
					status.code += `)`;
				} else if (field_is_trait) {
					// The conformer's setter takes ownership of a boxed handle.
					emit_trait_handle_rhs_c(node.right_value, traitField.type.name, nir_rhs, status);
				} else if (set_rhs_free_temp) {
					status.code += set_rhs_free_temp;
				} else if (set_rhs_text !== undefined) {
					status.code += set_rhs_text;
				} else {
					emit_rhs_value(node.right_value, nir_rhs, status);
				}
				status.code += `)`;
				if (set_rhs_free_temp) {
					status.code += `; ${status.audit ? "nomen_free_wrap" : "free"}(${set_rhs_free_temp}.ptr); })`;
				}

				return;
			}
		}
	}

	// Trait-typed field store (`h.pet = Cat(9)`, B5): the field holds a boxed
	// handle. The new handle is computed first (the RHS may read the field),
	// a value-struct conformer is boxed, and the displaced instance is then
	// reclaimed through the trait's `<Trait>_destroy` shim (its concrete
	// type is only known at run time).
	if (
		!node.operator &&
		!node.swap &&
		node.left_value.node_type === "access" &&
		(node.left_value as AccessNode).access.node_type === "access_field"
	) {
		const field_access_node = (node.left_value as AccessNode).access as AccessFieldNode;
		const trait_name = field_access_node.type?.name;
		if (
			trait_name &&
			!field_access_node.type!.is_ref &&
			status.traits.some((t) => t.name === trait_name)
		) {
			const init_target_is_self =
				(node.left_value as AccessNode).target.node_type === "value" &&
				((node.left_value as AccessNode).target as ValueNode).value === "self" &&
				status.current_function?.name === "#init";
			const init_field_key = `self.${field_access_node.name}`;
			const first_init_write =
				init_target_is_self && !status.init_assigned_fields?.has(init_field_key);
			if (init_target_is_self && status.init_assigned_fields) {
				status.init_assigned_fields.add(init_field_key);
			}
			const saved_len = begin_code_scratch(status);
			status.suppress_dereference = true;
			build_node(node.left_value, status);
			status.suppress_dereference = false;
			const field_access = end_code_scratch(status, saved_len);
			const id = (status.label_counter = (status.label_counter ?? 0) + 1);
			const temp = `_tfield_${id}`;
			status.code += `void *${temp} = `;
			emit_trait_handle_rhs_c(node.right_value, trait_name, nir_rhs, status);
			status.code += `;\n`;
			if (!first_init_write) {
				status.code += `if (${field_access}) { ${trait_name}_destroy(${field_access}); free(${field_access}); }\n`;
			}
			status.code += `${field_access} = ${temp};\n`;
			return;
		}
	}

	// Class field reassignment (`obj.field = rhs`) where the field is an
	// owned (mv) class slot: eagerly reclaim the field's old value before
	// overwriting it. At scope exit only the container's `<Container>_destroy`
	// runs, which frees the field's *current* value — any value displaced by
	// this assignment would otherwise leak (and its #destroy would never run).
	if (
		!node.operator &&
		node.left_value.node_type === "access" &&
		(node.left_value as AccessNode).access.node_type === "access_field"
	) {
		const access_lhs = node.left_value as AccessNode;
		const field_access_node = access_lhs.access as AccessFieldNode;
		const field_type = field_access_node.type;
		// Monomorphized name first (`Box<Node>` → `Box_Node`): a generic
		// class-typed field's destroy is the mono's (`Box_Node_destroy`), and
		// a name-only find would resolve the bare generic template.
		const field_struct = field_type?.name
			? structs_named(status.structs, mono_struct_name(field_type, status)).find((s) => s.is_class)
			: null;
		if (field_struct) {
			// Look up the field definition to check if it's `mv` (owned).
			// Only owned fields should be eagerly freed on reassignment.
			const target_type = type_from_value_node(access_lhs.target);
			const target_struct = target_type?.name
				? structs_named(status.structs, target_type.name).find((s) => !s.is_simple_type)
				: null;
			const field_def = target_struct?.fields.find((f) => f.name === field_access_node.name);
			// STRUCT_PLAN_3 B5: on a `mv struct`, a class-typed field is
			// an OWNED slot by TYPE (transfer-on-store) — the `mv` spelling
			// is not required. On a class the declaration still gates.
			const field_is_owned =
				field_def?.declaration === "mv" || (!!field_def && target_struct?.is_owning === true);
			if (field_is_owned) {
				// A custom `#init`'s first write to a `self.<field>` overwrites
				// garbage (fresh malloc — no displaced value to reclaim). Later
				// writes in the same init DO displace a real instance and
				// reclaim normally.
				const init_target_is_self =
					access_lhs.target.node_type === "value" &&
					(access_lhs.target as ValueNode).value === "self" &&
					status.current_function?.name === "#init";
				const init_field_key = `self.${field_access_node.name}`;
				const first_init_write =
					init_target_is_self && !status.init_assigned_fields?.has(init_field_key);
				if (init_target_is_self && status.init_assigned_fields) {
					status.init_assigned_fields.add(init_field_key);
				}
				// Capture the emitted field-access expression (e.g. `h->c`) by
				// building it into a scratch buffer then rolling back, so the
				// normal assignment path below re-emits it exactly once.
				const saved_len = begin_code_scratch(status);
				build_node(node.left_value, status);
				const field_access = end_code_scratch(status, saved_len);
				// A branching RHS (`holder.node = match …`) joins into a temp
				// FIRST (the scrutinee may still read the displaced field) — a
				// C `switch` statement cannot ride in expression position, and
				// the plain fall-through would emit `field = switch…` (invalid
				// C). The displaced destroy below then runs, and the joined
				// handle stores.
				let branch_temp: string | undefined;
				if (!node.operator && is_branch_expression(node.right_value)) {
					const join = branching_join(field_type, status);
					if (join && join.kind === "word") {
						branch_temp = `_reassign_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
						status.code += `struct ${field_struct.name}* ${branch_temp};\n`;
						const old_return_assign = status.return_assign;
						status.return_assign = branch_temp;
						build_node(node.right_value, status);
						status.return_assign = old_return_assign;
					}
				} else if (!node.operator && !node.swap && call_may_read_old_value(node.right_value)) {
					branch_temp = `_reassign_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
					status.code += `struct ${field_struct.name}* ${branch_temp} = `;
					emit_rhs_value(node.right_value, nir_rhs, status);
					status.code += `;\n`;
				}
				if (!first_init_write) {
					if (field_type?.is_nullable) {
						status.code += `if (${field_access}) { ${field_struct.name}_destroy(${field_access}); free(${field_access}); }\n`;
					} else {
						status.code += `${field_struct.name}_destroy(${field_access}); free(${field_access});\n`;
					}
				}
				if (branch_temp) {
					status.code += `${field_access} = ${branch_temp};\n`;
					return;
				}
				// Ownership transfer: assigning a bare variable to an owned
				// (`mv`) class field moves ownership from the source variable
				// to the field. Remove the source from whichever scope frame
				// holds it (the source may be declared in an OUTER scope when
				// the assignment sits inside an if/loop branch) so it is NOT
				// freed at scope exit (the field's container destroy reclaims
				// it). Without this, the source and the field alias the same
				// instance and both get freed -> use-after-free.
				// Mirrors aarch64's mark_moved_if_struct.
				if (node.right_value.node_type === "value") {
					splice_decl_from_c_scopes(status, (node.right_value as ValueNode).value);
				}
			}
		}
	}

	// A `field = mv local` store into a VALUE-struct field (List/Map/Buffer
	// …): ownership transfers from the local to the field. The plain store
	// shallow-copies the struct, so WITHOUT the splice the source local's
	// scope-exit destroy frees the buffer the field now points at (dangling
	// field — UAF at first use). Splice the source from its scope frame and
	// reclaim the displaced field value before the store. (`field = mv c
	// swap T()` was the sound workaround; this makes the plain form work.)
	// A FRESH-CALL RHS (`field = mv List<Attr>()`, or an un-annotated
	// constructor/function return — the checker treats fresh allocations as
	// moves) gets the same displaced reclaim: the store overwrites the field's
	// bytes, so the displaced value's owned resources must be destroyed first
	// (there is no source splice — nothing is transferred out of a variable).
	// A normalized METHOD-call RHS (`field = src.copy()` — the synthesized
	// copy's bare-local return normalizes the result to uniformly heap-owned;
	// borrow accessors are excluded by the classifier) is the same fresh-value
	// shape: without it the store fell through to the generic path and the
	// displaced field value's heap fields leaked at the store.
	// An owned `Array<T>` field store (`self.xs = Array.with(…)`): the
	// owning struct's destroy frees the field's buffer, so the displaced
	// buffer is freed here. The RHS is materialized first — it may read the
	// field it replaces. A custom `#init`'s first write overwrites garbage.
	if (
		!node.operator &&
		!node.swap &&
		node.left_value.node_type === "access" &&
		(node.left_value as AccessNode).access.node_type === "access_field"
	) {
		const access_lhs = node.left_value as AccessNode;
		const field = access_lhs.access as AccessFieldNode;
		if (field.type?.storage_kind === "heap_array" && !field.type.is_ref) {
			const field_key = `self.${field.name}`;
			const on_self_in_init =
				access_lhs.target.node_type === "value" &&
				(access_lhs.target as ValueNode).value === "self" &&
				status.current_function?.name === "#init";
			const first_init_write = on_self_in_init && !status.init_assigned_fields?.has(field_key);
			if (on_self_in_init) {
				if (!status.init_assigned_fields) status.init_assigned_fields = new Set();
				status.init_assigned_fields.add(field_key);
			}
			const cleared = release_moved_heap_array(node.right_value, status);
			const saved_len = begin_code_scratch(status);
			build_node(node.left_value, status);
			const field_access = end_code_scratch(status, saved_len);
			const id = (status.label_counter = (status.label_counter ?? 0) + 1);
			const temp = `_haf_${id}`;
			status.code += `{ __typeof__(${field_access}) ${temp} = `;
			emit_rhs_value(node.right_value, nir_rhs, status);
			status.code += `;\n`;
			if (!first_init_write) emit_heap_array_field_free(status, field.type, field_access);
			status.code += `${field_access} = ${temp};\n}\n`;
			if (cleared) status.code += `${cleared} = NULL;\n`;
			if (!status.c_field_override_depth) status.c_stmt_ends_block = true;
			return;
		}
	}

	const assign_rhs_is_moved_value =
		node.right_value.node_type === "value" && (node.right_value as ValueNode).is_moved;
	const assign_rhs_is_fresh_call =
		!node.swap &&
		(node.right_value.node_type === "func_call" || call_may_read_old_value(node.right_value));
	if (
		!node.operator &&
		node.left_value.node_type === "access" &&
		(node.left_value as AccessNode).access.node_type === "access_field" &&
		(assign_rhs_is_moved_value ||
			assign_rhs_is_fresh_call ||
			is_branch_expression(node.right_value))
	) {
		const access_lhs = node.left_value as AccessNode;
		const field_type = (access_lhs.access as AccessFieldNode).type;
		// The mono-resolved value-struct shape (List<string> → List_string —
		// the raw name is the bare generic `List`, which is not in the struct
		// table, so a name-only find silently skipped the reclaim AND the
		// source splice for every container field). Class-typed fields stay
		// excluded — the owned-class block above already reclaimed them.
		const field_resolved =
			field_type?.name && !field_type.is_view && !field_type.is_array
				? resolve_struct_type(field_type, status)
				: undefined;
		const field_struct = field_resolved && !field_resolved.is_class ? field_resolved : undefined;
		if (field_struct) {
			// Transfer: the source local (possibly declared in an OUTER scope
			// when the assignment sits inside an if/loop branch) must not be
			// destroyed at its scope exit.
			if (assign_rhs_is_moved_value) {
				splice_decl_from_c_scopes(status, (node.right_value as ValueNode).value);
			}
			const saved_len = begin_code_scratch(status);
			build_node(node.left_value, status);
			const field_access = end_code_scratch(status, saved_len);
			// Reclaim the field's displaced value (its current buffer/payloads)
			// — the store overwrites them. A custom `#init`'s first write to a
			// `self.<field>` overwrites garbage — nothing valid to destroy.
			const field_key = `self.${(access_lhs.access as AccessFieldNode).name}`;
			const first_init_write =
				access_lhs.target.node_type === "value" &&
				(access_lhs.target as ValueNode).value === "self" &&
				status.current_function?.name === "#init" &&
				!status.init_assigned_fields?.has(field_key);
			if (
				access_lhs.target.node_type === "value" &&
				(access_lhs.target as ValueNode).value === "self" &&
				status.current_function?.name === "#init"
			) {
				if (!status.init_assigned_fields) status.init_assigned_fields = new Set();
				status.init_assigned_fields.add(field_key);
			}
			const needs_displaced_reclaim =
				!first_init_write &&
				// A synthesized-copy field store (`c.inner = self.inner.copy()`)
				// displaces a BORROW seed (the shell constructor byte-copied
				// `self.inner` in) — dropping the alias is the whole store;
				// reclaiming it would free another owner's heap state.
				!(node as unknown as { displaced_is_alias?: boolean }).displaced_is_alias &&
				struct_needs_destroy_by_name(field_struct.name, status);
			// A call may READ the displaced field, through its receiver
			// (`h.r = h.r.copy()`) or an argument (`h.r = f(h.r.name)`), so the
			// result is materialized into a temp BEFORE the displaced reclaim
			// (the same temp-first posture the string field store uses).
			if (
				assign_rhs_is_moved_value ||
				(node.right_value.node_type === "func_call" && !call_may_read_old_value(node.right_value))
			) {
				if (needs_displaced_reclaim) {
					emit_struct_destroys(status, field_struct, field_access);
				}
				status.code += `${field_access} = `;
				emit_rhs_value(node.right_value, nir_rhs, status);
				status.code += `;\n`;
				return;
			}
			const id = (status.label_counter = (status.label_counter ?? 0) + 1);
			const temp = `_tfc_${id}`;
			// A branching RHS (`h.pt = match … -> Point(3,4)`) is a C
			// `switch` statement — it cannot ride as the temp's initializer.
			// Declare the temp bare, join the branches into it (the scrutinee
			// may still read the displaced field), then the displaced
			// reclaim + store below run unchanged.
			if (is_branch_expression(node.right_value)) {
				status.code += `{ struct ${field_struct.name} ${temp};\n`;
				const old_return_assign = status.return_assign;
				status.return_assign = temp;
				build_node(node.right_value, status);
				status.return_assign = old_return_assign;
			} else {
				status.code += `{ struct ${field_struct.name} ${temp} = `;
				emit_rhs_value(node.right_value, nir_rhs, status);
				status.code += `;\n`;
			}
			if (needs_displaced_reclaim) {
				emit_struct_destroys(status, field_struct, field_access);
			}
			status.code += `${field_access} = ${temp};\n}\n`;
			if (!status.c_field_override_depth) status.c_stmt_ends_block = true;
			return;
		}
	}

	// A `view T` field assignment (`obj.field = rhs`): the field is a
	// non-mv (ptr, len) pair — store it raw. Nothing is duplicated and
	// the displaced pair owns nothing, so there is no free / strdup /
	// ownership bookkeeping (unlike an owned string field). The RHS goes
	// through c_view_string_arg: a view value passes through; an owned fat
	// string wraps into the (nomen_view){ ptr, len } form.
	if (
		!node.operator &&
		node.left_value.node_type === "access" &&
		(node.left_value as AccessNode).access.node_type === "access_field" &&
		(node.left_value as AccessNode).access.type?.is_view
	) {
		const saved_len = begin_code_scratch(status);
		build_node(node.left_value, status);
		const field_access = end_code_scratch(status, saved_len);
		status.code += `${field_access} = `;
		c_view_string_arg(node.right_value, status);
		status.code += `;\n`;
		return;
	}

	// A plain `string` field assignment (`obj.field = rhs`): the field keeps a
	// heap-owned value. For CLASS targets the field is always heap (`_init`
	// strdup's defaults; <Class>_destroy frees unconditionally), so the old
	// value is freed eagerly here. For VALUE-struct targets construction may
	// leave a static literal in the field — free the old value only when a
	// previous assignment recorded it, and record the field so auto_free (or
	// the mv-site release) reclaims the final value. A fresh-heap RHS
	// (is_owned_heap_temp — the C backend strdup's every string return) is
	// stored directly; anything else is strdup'd so the field owns a copy.
	if (
		!node.operator &&
		node.left_value.node_type === "access" &&
		(node.left_value as AccessNode).access.node_type === "access_field" &&
		(node.left_value as AccessNode).access.type?.name === "string" &&
		!(node.left_value as AccessNode).access.type?.is_ref &&
		!(node.left_value as AccessNode).access.type?.is_array &&
		// A compiler-temp destination override (sret/expression boundary —
		// emit_field_overrides stamps `raw_field_store`) must stay a RAW
		// pair store: the strdup+record lowering would orphan the heap-field
		// record at the struct-return boundary.
		!(node as unknown as { raw_field_store?: boolean }).raw_field_store
	) {
		const access_lhs = node.left_value as AccessNode;
		const field_access_node = access_lhs.access as AccessFieldNode;
		let target_type = type_from_value_node(access_lhs.target);
		// The implicit `self` param may carry no type on its ValueNode —
		// resolve it against the struct being built (mirrors build_access_node).
		if (
			!target_type?.name &&
			access_lhs.target.node_type === "value" &&
			(access_lhs.target as ValueNode).value === "self" &&
			status.current_struct
		) {
			target_type = new Type(status.current_struct.name);
		}
		// Resolve the MONO for a generic target (`Box<string>` → `Box_string`):
		// the bare template's `is_owning` flag is unset (ownership is derived
		// per mono at check time), so classifying through the template would
		// route a mv mono's field store down the raw/record path and leak
		// its displaced heap value. Mirrors the aarch64 backend's
		// field_is_struct_string.
		const mono_target_name = target_type?.type_args?.length
			? mono_type_name(target_type)
			: target_type?.name;
		const target_struct = mono_target_name
			? structs_named(status.structs, mono_target_name).find((s) => !s.is_simple_type)
			: null;
		const target_var =
			access_lhs.target.node_type === "value" ? (access_lhs.target as ValueNode).value : "";
		const self_target = target_var === "self";
		const tracked_key = `${target_var}.${field_access_node.name}`;
		// A custom `#init`'s first write to a `self.<field>` overwrites
		// garbage — no displaced string to free (see init_assigned_fields).
		const first_init_write =
			self_target &&
			status.current_function?.name === "#init" &&
			!status.init_assigned_fields?.has(tracked_key);
		if (self_target && status.current_function?.name === "#init") {
			if (!status.init_assigned_fields) status.init_assigned_fields = new Set();
			status.init_assigned_fields.add(tracked_key);
		}
		const old_was_heap =
			(!!target_struct?.is_class && !first_init_write) ||
			// B1 cutover: an OWNING struct's string fields are uniformly heap
			// (the ctor strdup'd the seed, every store strdups), so any
			// displaced value is heap and is freed unconditionally — unless
			// the caller already reclaimed the displaced seed (the
			// construction-temp override path's explicit pre-reclaim).
			(!!target_struct &&
				owns_strings_uniformly(target_struct) &&
				!first_init_write &&
				(node as unknown as { displace_reclaimed?: boolean }).displace_reclaimed !== true) ||
			!!status.heap_string_fields?.has(tracked_key);
		// A `self.field = …` write inside a VALUE-struct method writes through
		// to the caller's storage (ownership is tracked by the CALLER via
		// heap_string_fields, dropped at the call site by
		// drop_self_written_string_field_records) — strdup'ing here would
		// leave an untracked heap copy, so it keeps the raw store. A CLASS
		// `self.field = …` is always-heap (`_init` strdup's defaults,
		// `<Class>_destroy` frees unconditionally), so it gets the
		// ownership-normalized lowering like any other class target —
		// otherwise the field ends up holding a borrow (a rodata literal or a
		// caller-owned heap string) that destroy invalidly frees. Mirrors the
		// aarch64 backend's `target_is_class ||` gate.
		// B1 cutover: an OWNING struct target joins the class — its fields
		// are uniformly heap (the caller's scope-exit destroy frees them
		// unconditionally), so a method's `self.field = …` MUST strdup
		// (a raw rodata store would be freed by that destroy) and the
		// displaced value is always heap. A nested mv target
		// (`a.x.s = …`) likewise: the field lives inside a mv struct,
		// so the ownership-normalized lowering applies even without a
		// tracked `target_var`.
		// A nested class target (`a.x.s` where `x` is a class) has no direct
		// `target_var`, but it is still an always-heap class field, so it must
		// take this ownership-normalized lowering too (otherwise the field
		// holds a rodata literal/<Class>_destroy frees it).
		const is_class_target = !!target_struct?.is_class;
		const is_owning_target = !!target_struct && owns_strings_uniformly(target_struct);
		if (
			target_struct &&
			(target_var || is_class_target || is_owning_target) &&
			(!self_target || is_class_target || is_owning_target)
		) {
			const fresh_heap = is_owned_heap_temp(node.right_value, status);
			// A literal `null` RHS zero-initializes the nullable field's pair
			// (a bare `0` inside nomen_str_dup(...) would be a C type error;
			// the NULL `.ptr` keeps the free paths no-op-safe). The displaced
			// old value is still reclaimed below.
			const rhs_is_null_value =
				node.right_value.node_type === "value" && (node.right_value as ValueNode).value === "null";
			// D3 transfer: a `field = mv p` store where `p` is a named string
			// that owns its bytes takes the buffer RAW (no dup) — the field
			// becomes the sole owner and the donor's scope-exit free is
			// suppressed (the runtime owns-flag when it carries one, else the
			// moved splice). A donor the predicate cannot vouch for keeps the
			// dup below (the field must own an independent copy).
			const rhs_donor_name =
				!rhs_is_null_value &&
				node.right_value.node_type === "value" &&
				(node.right_value as ValueNode).is_moved === true &&
				typeof (node.right_value as ValueNode).value === "string"
					? (node.right_value as ValueNode).value
					: undefined;
			const moved_string_donor_owns =
				rhs_donor_name !== undefined && string_transfer_donor_owns_heap(status, rhs_donor_name);
			// Capture the field-access expression (e.g. `b->text`) by building
			// it in a scratch buffer then rolling back, so it can be referenced
			// multiple times.
			const saved_len = begin_code_scratch(status);
			build_node(node.left_value, status);
			const field_access = end_code_scratch(status, saved_len);
			const temp = `_nomen_strfield_${string_field_counter++}`;
			// The RHS's hoisted temps (an interpolation's `_param_N` copy of
			// a string argument) are statements: surface them before the
			// braced store, or they land inside the temp's initializer.
			if (!rhs_is_null_value) emit_allocations(node.right_value, status);
			if (old_was_heap && build_string_append(node.right_value, field_access, status)) {
				if (!target_struct.is_class && !target_struct.is_owning)
					(status.heap_string_fields ??= new Set()).add(tracked_key);
				return;
			}
			// A branching RHS is a C `switch` statement, not an expression —
			// it cannot ride as the temp's initializer. Declare the temp bare
			// and join the branches into it through return_assign, every
			// branch forced to produce an owned copy: the field must own heap
			// (the store below moves the temp in, and the destroy/record
			// paths free the field unconditionally once recorded).
			if (is_branch_expression(node.right_value) && !rhs_is_null_value) {
				status.code += `{\nnomen_string ${temp};\n`;
				const old_return_assign = status.return_assign;
				const old_join_owned = status.join_needs_owned_string;
				status.return_assign = temp;
				status.join_needs_owned_string = true;
				build_node(node.right_value, status);
				status.join_needs_owned_string = old_join_owned;
				status.return_assign = old_return_assign;
			} else {
				status.code += `{\nnomen_string ${temp} = `;
				if (rhs_is_null_value) {
					status.code += `(nomen_string){0, 0}`;
				} else if (fresh_heap || moved_string_donor_owns) {
					emit_rhs_value(node.right_value, nir_rhs, status);
				} else {
					status.code += `nomen_str_dup(`;
					emit_rhs_value(node.right_value, nir_rhs, status);
					status.code += `)`;
				}
				status.code += `;\n`;
			}
			if (old_was_heap) {
				status.code += `free(${field_access}.ptr);\n`;
			}
			status.code += `${field_access} = ${temp};\n}\n`;
			if (moved_string_donor_owns && rhs_donor_name !== undefined) {
				const src_flag = status.c_mv_owns_flags?.get(rhs_donor_name);
				if (src_flag !== undefined) {
					status.code += `${src_flag} = 1;\n`;
				} else {
					if (!status.moved_string_vars) status.moved_string_vars = new Set();
					status.moved_string_vars.add(rhs_donor_name);
				}
			}
			// B1 cutover: OWNING structs never record — their string fields are
			// uniformly heap and the scope-exit destroy frees them
			// unconditionally; a record would double-free with that destroy.
			// Non-mv value structs keep the per-assignment records (the
			// displaced value may still be a rodata borrow there).
			if (!target_struct.is_class && !target_struct.is_owning) {
				if (!status.heap_string_fields) status.heap_string_fields = new Set<string>();
				status.heap_string_fields.add(tracked_key);
			}
			// The braced store is this statement's final emission — self-report
			// so the statement tail skips the `;\n` (statement_tail.ts). Not
			// reported from inside emit_field_overrides' synthetic assignments
			// (mid-statement; a terminator follows each).
			if (!status.c_field_override_depth) status.c_stmt_ends_block = true;
			return;
		}
	}

	// Enum-with-data FIELD assignment (`obj.field = rhs`): the field owns its
	// active case's payloads, so the displaced value's payloads are freed
	// (tag-guarded) before the store. The RHS transfers ownership by value
	// (case construction strdups its string args; a call result owns its
	// payloads), matching the local-enum reassignment below. Reference
	// payloads are released too via the enum's helper.
	if (
		!node.operator &&
		node.left_value.node_type === "access" &&
		(node.left_value as AccessNode).access.node_type === "access_field"
	) {
		const field_type = (node.left_value as AccessNode).access.type;
		const field_enum =
			field_type?.name && !field_type.is_ref
				? status.enums.find((e) => e.name === field_type.name && e.has_associated_data)
				: undefined;
		if (field_enum) {
			const saved_len = begin_code_scratch(status);
			build_node(node.left_value, status);
			const field_access = end_code_scratch(status, saved_len);
			// A custom `#init`'s first write to a `self.<field>` overwrites
			// garbage — there are no valid payloads to free.
			const enum_target = (node.left_value as AccessNode).target;
			const enum_field_key = `self.${field_access_node_name(node)}`;
			const enum_first_init_write =
				enum_target.node_type === "value" &&
				(enum_target as ValueNode).value === "self" &&
				status.current_function?.name === "#init" &&
				!status.init_assigned_fields?.has(enum_field_key);
			if (
				enum_target.node_type === "value" &&
				(enum_target as ValueNode).value === "self" &&
				status.current_function?.name === "#init"
			) {
				if (!status.init_assigned_fields) status.init_assigned_fields = new Set();
				status.init_assigned_fields.add(enum_field_key);
			}
			if (!enum_first_init_write) {
				status.code += `${field_enum.name}_free_payloads(&${field_access});\n`;
			}
			status.code += `${field_access} = `;
			emit_rhs_value(node.right_value, nir_rhs, status);
			status.code += `;\n`;
			return;
		}
	}

	/**
	 * The field name of a `self.<field>` assignment LHS, for the
	 * `init_assigned_fields` bookkeeping in paths that don't bind `access_lhs`.
	 */
	function field_access_node_name(node: AssignmentNode): string {
		const access = (node.left_value as AccessNode).access as AccessFieldNode;
		return access.name;
	}

	// `for ref x of string_array` item reassignment: the item is a loop-scoped
	// slot with a runtime owns-flag (`_owned_x`, declared at the loop head —
	// see build_for_loop_node). Every stored value must be OWNED: a fresh-heap
	// RHS (a call/op result) stores directly; anything else (a rodata literal,
	// another variable's pair, a container borrow view) is strdup'd into an
	// independent copy. The displaced value is freed only when the flag says
	// the item owns (an un-reassigned iteration still aliases the array row —
	// freeing it would reclaim the row under the slot's feet). The flag then
	// turns 1, and the writeback transfers the owned pair into the slot
	// instead of strdup'ing it (which leaked one allocation per reassigned
	// iteration). Registered only while the loop body builds, and a declared
	// local of the same name (a shadowing `var x` in the body) resolves
	// through its declaration and never reaches this arm.
	if (
		!node.swap &&
		!node.operator &&
		node.left_value.node_type === "value" &&
		!find_decl_in_c_scopes(status, (node.left_value as ValueNode).value) &&
		status.ref_for_string_items?.has((node.left_value as ValueNode).value)
	) {
		const lhs_name = (node.left_value as ValueNode).value;
		// Fresh-heap classification (shape-based — the access/call node's
		// cached `.type` is not always stamped here, and a dup wrapper around
		// an already-owned call result would abandon the call's own return):
		// a concat/interpolation, a function call, or a non-borrow-accessor
		// method call yields an owned value the item can store directly;
		// anything else (a rodata literal, another variable's pair, a
		// container borrow view) is strdup'd into an independent copy.
		const rhs_fresh = (() => {
			const rhs = node.right_value;
			const type_name = (rhs as unknown as { type?: { name?: string } }).type?.name;
			if (type_name !== undefined && type_name !== "string") return false;
			if (rhs.node_type === "op" || rhs.node_type === "func_call") return true;
			if (rhs.node_type === "access") {
				const access = (rhs as AccessNode).access;
				if (access.node_type !== "access_func") return false;
				const fn = access as AccessFunctionCallNode;
				return !call_returns_borrow(fn);
			}
			return false;
		})();
		// A `mv` RHS degrades to a value copy here: the item takes an
		// independent owned duplicate and the donor keeps its own cleanup —
		// no transfer bookkeeping through a slot that isn't a tracked local.
		const id = (status.label_counter = (status.label_counter ?? 0) + 1);
		const temp = `_ref_item_${id}`;
		status.code += `nomen_string ${temp} = `;
		if (!rhs_fresh) status.code += `nomen_str_dup(`;
		emit_rhs_value(node.right_value, nir_rhs, status);
		if (!rhs_fresh) status.code += `)`;
		status.code += `;\n`;
		// Temp-first: the RHS expression may read the item (`x = x + "!"`), so
		// the displaced free runs only after the copy is materialized.
		status.code += `if (_owned_${lhs_name}) { free(${c_function_name(lhs_name)}.ptr); }\n`;
		status.code += `${c_function_name(lhs_name)} = ${temp};\n`;
		status.code += `_owned_${lhs_name} = 1;\n`;
		return;
	}

	// Borrowed string RHS (e.g. `filename = init.args.at(1)`): the LHS gives up
	// ownership — `args.at()` returns a pointer into argv (or a container's
	// storage), which must not be freed. Record the LHS in string_borrow_vars so
	// auto_free — which runs in the variable's *declaration* scope, possibly an
	// outer scope we can't reach from here — skips it. Reclaim the LHS's OLD
	// owned value now (its current pointer, before the overwrite) so it doesn't
	// leak — but only if the LHS isn't already itself a borrow (a second borrow
	// reassignment must not free the prior borrow).
	if (
		!node.operator &&
		node.left_value.node_type === "value" &&
		is_string_borrow(node.right_value)
	) {
		const lhs_name = (node.left_value as ValueNode).value;
		// Search every scope frame: the LHS may be declared in an outer scope
		// (e.g. reassigned inside an if branch), and the displaced owned value
		// must still be reclaimed eagerly.
		const lhs_hit = find_decl_in_c_scopes(status, lhs_name);
		const lhs_decl = lhs_hit ? lhs_hit.frame[lhs_hit.index] : undefined;
		const lhs_type = lhs_decl?.type || status.variable_types?.get(lhs_name);
		// Only string-typed LHS need borrow handling — an int/struct element
		// access like `first = p.at(0)` (int array) is a plain value copy with
		// no ownership to manage, and freeing it would be invalid.
		if (lhs_type?.name === "string") {
			// Force-heap target (the scan proved it receives a heap value
			// somewhere later): the variable must own heap on EVERY path, so
			// the borrow reception is strdup'd into an owned copy instead of
			// the raw borrow store. The variable stays a FULL owner — its decl
			// is never spliced and string_borrow_vars is never joined — so a
			// later reassignment (`b = t`, possibly conditionally) takes the
			// owned-string path and frees the displaced copy validly.
			// Temp-first: the borrow expression may read the LHS.
			//
			// An OWNING local takes the same copy (aarch64 parity): turning it
			// into a borrow would tie it to storage that may die first — a
			// `ref out` call lending a temporary argument (`at_or`'s fallback)
			// made in an inner block or a loop iteration.
			const owning_local = !!lhs_hit && !status.string_borrow_vars?.has(lhs_name);
			if (status.force_heap_strings?.has(lhs_name) || owning_local) {
				const id = (status.label_counter = (status.label_counter ?? 0) + 1);
				const temp = `_borrow_dup_${id}`;
				status.code += `nomen_string ${temp} = nomen_str_dup(`;
				emit_rhs_value(node.right_value, nir_rhs, status);
				status.code += `);\n`;
				status.code += `free(${c_function_name(lhs_name)}.ptr);\n`;
				status.code += `${c_function_name(lhs_name)} = ${temp};\n`;
				if (!status.heap_strings) status.heap_strings = new Set();
				status.heap_strings.add(lhs_name);
				return;
			}
			const was_borrow = !!status.string_borrow_vars?.has(lhs_name);
			if (!status.string_borrow_vars) status.string_borrow_vars = new Set();
			status.string_borrow_vars.add(lhs_name);
			if (!was_borrow) {
				if (lhs_hit) lhs_hit.frame.splice(lhs_hit.index, 1);
				status.code += `free(${c_function_name(lhs_name)}.ptr);\n`;
			}
		}

		// Fall through to the generic `lhs = rhs` emission below.
	}

	// String/class variable reassignment: eagerly free the old heap value
	// (so it doesn't leak), then decide whether the variable still owns a
	// heap value. If the RHS is a fresh allocation (function call, operation,
	// method result), the variable owns the new value — keep it in
	// scoped_declarations so auto_free frees it at scope exit. If the RHS is
	// a bare variable (alias) or a literal (not heap), remove it from
	// scoped_declarations so auto_free skips it (matches aarch64's
	// heap_strings / class-anchor tracking).
	// For class vars: the RHS source variable transfers ownership to the LHS
	// (removed from scoped_declarations so it won't be double-freed).
	if (!node.operator && node.left_value.node_type === "value") {
		const lhs_name = (node.left_value as ValueNode).value;
		// Resolve the LHS's declaration through every scope frame (innermost
		// first) so a trait-typed local declared in an OUTER scope is found
		// from inside a loop/if body, and a shadowing inner declaration never
		// inherits the outer one's trait record.
		const lhs_scope_hit = find_decl_in_c_scopes(status, lhs_name);
		const lhs_decl = status.scoped_declarations.find((d) => d.name === lhs_name);
		// class_vars is copy-on-enter per scope (enter_c_scope), so entries
		// from enclosing scopes stay visible here, while a sibling scope's
		// same-named entry never leaks in.
		const lhs_in_class_vars = !!status.class_vars?.has(lhs_name);
		const lhs_type = lhs_decl?.type || status.variable_types?.get(lhs_name);
		// Resolve the MONO struct (`Task<string>` → Task_string): a generic
		// class var's declared type carries type args, and the destroy/free
		// must target the monomorphized struct's functions, not the bare
		// generic (which has none). No-op for non-generic types.
		const lhs_mono_name = lhs_type ? mono_type_name(lhs_type) : "";
		const lhs_struct = lhs_mono_name ? structs_named(status.structs, lhs_mono_name).at(0) : null;
		const lhs_is_string = lhs_type?.name === "string";
		const lhs_is_class = !!lhs_struct?.is_class || lhs_in_class_vars;
		// A trait-typed class local (`var Speaker s = Dog(); s = Cat()`)
		// reclaims its old instance via the trait's `<Trait>_destroy` shim
		// (the concrete type at runtime may differ from the initializer's
		// after a prior reassignment), then stores the new pointer. The RHS
		// is cast to `void *` so any conforming class pointer assigns. The
		// trait name comes from the LHS's own declaration (scope-correct),
		// never a body-global name map.
		const lhs_trait_class = lhs_scope_hit
			? lhs_scope_hit.frame[lhs_scope_hit.index].trait_class_trait
			: undefined;
		if (lhs_trait_class !== undefined && !node.operator) {
			const rhs = node.right_value;
			const rhs_is_bare_value = rhs.node_type === "value";
			// Alias safety (B4 trait handles): a slot that is itself an
			// ALIAS of another trait local owns nothing — reassignment
			// overwrites the pointer without reclaiming (the source still
			// owns the instance). And when THIS slot has live aliases, the
			// displaced instance is still shared — skip the destroy (bounded
			// leak) rather than dangle them.
			const lhs_is_alias_copy = !!status.class_alias_vars?.has(lhs_name);
			const lhs_has_alias = !!status.aliased_class_sources?.has(lhs_name);
			const reclaim = !lhs_is_alias_copy && !lhs_has_alias;
			// A branching RHS joins FIRST (the arms may still read the
			// destination — a C `switch` statement cannot ride in expression
			// position either): concrete conformer arms join into a
			// concrete-struct temp and box the winner at the join point (the
			// return path's concrete-branch boxing, lifted here); trait-handle
			// arms join the handle word. The displaced reclaim below then
			// runs unchanged.
			let branch_join_temp: string | undefined;
			let branch_join_struct: StructNode | undefined;
			let branch_join_trait_handle = false;
			if (is_branch_expression(rhs)) {
				const uniform = uniform_branch_conformer(
					rhs,
					lhs_trait_class,
					status,
					type_from_value_node,
				);
				if (uniform?.struct || uniform?.is_trait_handle) {
					branch_join_struct = uniform.struct;
					branch_join_trait_handle = !!uniform.is_trait_handle;
					branch_join_temp = `_tjoin_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
					if (branch_join_struct) {
						status.code += `struct ${branch_join_struct.name} ${branch_join_temp};\n`;
					} else {
						status.code += `void *${branch_join_temp};\n`;
					}
					const old_return_assign = status.return_assign;
					status.return_assign = branch_join_temp;
					build_node(rhs, status);
					status.return_assign = old_return_assign;
				}
			}
			if (branch_join_temp && branch_join_trait_handle) {
				if (reclaim) {
					if (lhs_type?.is_nullable) {
						status.code += `if (${c_function_name(lhs_name)}) { ${lhs_trait_class}_destroy(${c_function_name(lhs_name)}); free(${c_function_name(lhs_name)}); }\n`;
					} else {
						status.code += `${lhs_trait_class}_destroy(${c_function_name(lhs_name)}); free(${c_function_name(lhs_name)});\n`;
					}
				}
				status.code += `${c_function_name(lhs_name)} = ${branch_join_temp};\n`;
				return;
			}
			// STRUCT_PLAN_3 B4 — a value-struct conformer RHS boxes into the
			// trait slot (T1: the annotation is the marker; T2: boxing takes
			// ownership). A bare concrete local MOVED in: strdup its
			// unrecorded string fields in place, copy the bytes into a fresh
			// box, and drop the donor's teardown and records. A fresh
			// temporary (constructor / struct-returning call) constructs into
			// a stack temp, strdups, and moves into the box.
			const rhs_type = branch_join_struct
				? new Type(branch_join_struct.name)
				: type_from_value_node(rhs);
			const rhs_concrete_struct =
				branch_join_struct ??
				(rhs_type?.name && !status.traits.find((t) => t.name === rhs_type.name)
					? structs_named(status.structs, rhs_type.name).find(
							(st) => !st.is_simple_type && !st.is_class,
						)
					: undefined);
			if (rhs_concrete_struct) {
				// A mv struct's direct string fields are uniformly heap;
				// the mv transfers them to the box (strdup'ing would orphan
				// the donor's copy — LEAK). Mirrors the C declaration boxing.
				const strdup_string_fields =
					!owns_strings_uniformly(rhs_concrete_struct) &&
					!rhs_concrete_struct.functions.some((f) => f.name === "#destroy") &&
					struct_needs_auto_destroy(rhs_concrete_struct, status);
				const string_fields = strdup_string_fields ? direct_string_fields(rhs_concrete_struct) : [];
				const donor_name = rhs.node_type === "value" ? (rhs as ValueNode).value : undefined;
				// Reclaim the displaced box first (the RHS may reference the
				// LHS — compute the new box before freeing).
				const id = (status.label_counter = (status.label_counter ?? 0) + 1);
				const temp = `_treassign_${id}`;
				if (donor_name !== undefined && /^[A-Za-z_][A-Za-z0-9_]*$/.test(donor_name)) {
					const recorded = new Set<string>();
					for (const key of status.heap_string_fields ?? []) {
						if (key.startsWith(`${donor_name}.`)) {
							recorded.add(key.slice(donor_name.length + 1));
						}
					}
					const unrecorded = string_fields.filter((f) => !recorded.has(f.name));
					if (unrecorded.length > 0) {
						status.code += `{ struct ${rhs_concrete_struct.name} *_src = (struct ${rhs_concrete_struct.name} *)&`;
						status.suppress_dereference = true;
						build_node(rhs, status);
						status.suppress_dereference = false;
						status.code += `; `;
						for (const f of unrecorded) {
							status.code += `_src->${f.name} = nomen_str_dup(_src->${f.name}); `;
						}
						status.code += `};\n`;
					}
					for (const key of Array.from(status.heap_string_fields ?? [])) {
						if (key.startsWith(`${donor_name}.`)) status.heap_string_fields!.delete(key);
					}
					splice_decl_from_c_scopes(status, donor_name);
					if (!status.moved) status.moved = new Set();
					status.moved.add(donor_name);
					status.code += `void *${temp} = (void *)malloc(sizeof(struct ${rhs_concrete_struct.name}));\n`;
					status.code += `*(struct ${rhs_concrete_struct.name} *)${temp} = `;
					status.suppress_dereference = true;
					build_node(rhs, status);
					status.suppress_dereference = false;
					status.code += `;\n`;
				} else {
					// Fresh temporary (constructor / struct-returning call — or
					// the prebuilt branching join temp): construct into a stack
					// temp, strdup its string fields, mv the bytes into the box.
					const box_temp = branch_join_temp ?? `_tbox_${id}`;
					if (!branch_join_temp) {
						status.code += `struct ${rhs_concrete_struct.name} ${box_temp} = `;
						emit_rhs_value(rhs, nir_rhs, status);
						status.code += `;\n`;
					}
					for (const f of string_fields) {
						status.code += `${box_temp}.${f.name} = nomen_str_dup(${box_temp}.${f.name});\n`;
					}
					status.code += `void *${temp} = (void *)malloc(sizeof(struct ${rhs_concrete_struct.name}));\n`;
					status.code += `*(struct ${rhs_concrete_struct.name} *)${temp} = ${box_temp};\n`;
				}
				if (reclaim) {
					if (lhs_type?.is_nullable) {
						status.code += `if (${c_function_name(lhs_name)}) { ${lhs_trait_class}_destroy(${c_function_name(lhs_name)}); free(${c_function_name(lhs_name)}); }\n`;
					} else {
						status.code += `${lhs_trait_class}_destroy(${c_function_name(lhs_name)}); free(${c_function_name(lhs_name)});\n`;
					}
				}
				status.code += `${c_function_name(lhs_name)} = ${temp};\n`;
				return;
			}
			// A bare TRAIT-typed RHS assigns the handle — an alias (the
			// source keeps mv). Record the alias so neither side reclaims
			// the shared instance (the same deferred-free posture classes use).
			if (
				rhs_is_bare_value &&
				!!status.traits.find((t) => t.name === (rhs as ValueNode).type?.name)
			) {
				const src_name = (rhs as ValueNode).value;
				if (!status.class_alias_vars) status.class_alias_vars = new Set();
				status.class_alias_vars.add(lhs_name);
				if (!status.aliased_class_sources) status.aliased_class_sources = new Set();
				status.aliased_class_sources.add(src_name);
			}
			// Compute a non-bare RHS into a temp first to avoid use-after-free
			// when it references the LHS.
			if (!rhs_is_bare_value) {
				const id = (status.label_counter = (status.label_counter ?? 0) + 1);
				const temp = `_treassign_${id}`;
				status.code += `void *${temp} = (void *)`;
				emit_rhs_value(rhs, nir_rhs, status);
				status.code += `;\n`;
				if (reclaim) {
					if (lhs_type?.is_nullable) {
						status.code += `if (${c_function_name(lhs_name)}) { ${lhs_trait_class}_destroy(${c_function_name(lhs_name)}); free(${c_function_name(lhs_name)}); }\n`;
					} else {
						status.code += `${lhs_trait_class}_destroy(${c_function_name(lhs_name)}); free(${c_function_name(lhs_name)});\n`;
					}
				}
				status.code += `${c_function_name(lhs_name)} = ${temp};\n`;
			} else {
				if (reclaim) {
					if (lhs_type?.is_nullable) {
						status.code += `if (${c_function_name(lhs_name)}) { ${lhs_trait_class}_destroy(${c_function_name(lhs_name)}); free(${c_function_name(lhs_name)}); }\n`;
					} else {
						status.code += `${lhs_trait_class}_destroy(${c_function_name(lhs_name)}); free(${c_function_name(lhs_name)});\n`;
					}
				}
				status.code += `${c_function_name(lhs_name)} = (void *)`;
				emit_rhs_value(rhs, nir_rhs, status);
				status.code += `;\n`;
			}
			return;
		}
		// An owned string may be declared in an outer scope (`var s = ""`) and
		// reassigned inside a loop body, where scoped_declarations has been
		// reset (so lhs_decl is undefined). owned_string_vars persists across
		// scope resets, so use it to still reclaim the displaced value.
		const lhs_is_owned_string =
			lhs_is_string &&
			!!status.owned_string_vars?.has(lhs_name) &&
			!status.string_borrow_vars?.has(lhs_name);
		// `ref` class param reassignment (`h = Holder(...)` where h is a
		// double-pointer `struct T **`): eagerly destroy+free the caller's OLD
		// instance (`*h`), then write the new instance back through the slot
		// (`*h = ...`). Mirrors aarch64's ref_class_slots write-back. This is
		// the caller's memory; no borrows of the old value survive across the
		// call boundary, so eager reclamation is safe.
		const ref_param_type = status.ref_class_param_types?.get(lhs_name);
		if (status.ref_class_params?.has(lhs_name) && ref_param_type) {
			const mono = mono_type_name(ref_param_type);
			const destroy_struct =
				structs_named(status.structs, mono).find((s) => !s.is_generic) ??
				structs_named(status.structs, ref_param_type.name).at(0);
			if (!destroy_struct) {
				status.code += `*${c_function_name(lhs_name)} = `;
				emit_rhs_value(node.right_value, nir_rhs, status);
				status.code += `;\n`;
				return;
			}
			if (ref_param_type.is_nullable) {
				status.code += `if (*${c_function_name(lhs_name)}) { ${destroy_struct.name}_destroy(*${c_function_name(lhs_name)}); free(*${c_function_name(lhs_name)}); }\n`;
			} else {
				status.code += `${destroy_struct.name}_destroy(*${c_function_name(lhs_name)}); free(*${c_function_name(lhs_name)});\n`;
			}
			status.code += `*${c_function_name(lhs_name)} = `;
			emit_rhs_value(node.right_value, nir_rhs, status);
			status.code += `;\n`;
			return;
		}
		// `ref` TRAIT param reassignment (`sp = Cat()` where sp is a
		// `void **` pointer to the caller's boxed-handle slot): box the new
		// conformer into a temp, reclaim the displaced handle through the
		// trait's destroy shim, then swap the handle through the slot. The
		// caller's binding re-types with it — the write-back IS the
		// reassignment (mirrors the ref-class double-pointer path above,
		// which destroys and frees because a class instance is its own
		// malloc; here the box is the callee's malloc too).
		if (status.ref_trait_params?.has(lhs_name)) {
			const param_trait = status.ref_trait_param_types?.get(lhs_name);
			const rhs_type = type_from_value_node(node.right_value);
			if (rhs_type?.name === "null" && param_trait?.name) {
				status.code += `if (*${c_function_name(lhs_name)}) { ${param_trait.name}_destroy(*${c_function_name(lhs_name)}); free(*${c_function_name(lhs_name)}); }\n`;
				status.code += `*${c_function_name(lhs_name)} = 0;\n`;
				return;
			}
			const rhs_struct = structs_named(status.structs, mono_type_name(rhs_type)).find(
				(s) => !s.is_generic,
			);
			if (rhs_struct && param_trait?.name) {
				const id = (status.label_counter = (status.label_counter ?? 0) + 1);
				const tmp = `_ref_box_${id}`;
				const guard_open = param_trait.is_nullable ? `if (*${c_function_name(lhs_name)}) { ` : "";
				const guard_close = param_trait.is_nullable ? ` }` : "";
				status.code += `{ struct ${rhs_struct.name} ${tmp} = `;
				build_node(node.right_value, status);
				status.code += `; `;
				status.code += `${guard_open}${param_trait.name}_destroy(*${c_function_name(lhs_name)}); free(*${c_function_name(lhs_name)});${guard_close} `;
				status.code += `*${c_function_name(lhs_name)} = (void *)malloc(sizeof(struct ${rhs_struct.name})); `;
				status.code += `*(struct ${rhs_struct.name} *)(*${c_function_name(lhs_name)}) = ${tmp}; }\n`;
				return;
			}
		}
		// If the LHS was previously moved out (`take(mv a)`), its old value is
		// owned by the callee and must NOT be reclaimed here. Just overwrite —
		// the fall-through path emits `a = <rhs>` — and clear the moved flag so
		// the new value is tracked normally again.
		if (status.moved?.has(lhs_name) && lhs_is_class) {
			status.moved.delete(lhs_name);
			// Re-register the slot so the NEW value is reclaimed at scope exit,
			// unless the RHS is `null` or a bare alias (both are value-nodes and
			// don't create a new owned instance here). The original decl was
			// spliced when the var was moved out, so reconstruct one from the
			// known LHS type.
			if (node.right_value.node_type !== "value" && lhs_type) {
				const decl =
					lhs_decl ?? new DeclarationNode(node.start, "private", "var", lhs_name, lhs_type);
				if (!status.scoped_declarations.some((d) => d.name === lhs_name)) {
					status.scoped_declarations.push(decl);
				}
			}
			// Fall through to the normal `lhs = rhs` emission below.
		} else if (
			(lhs_decl || lhs_in_class_vars || lhs_is_owned_string) &&
			(lhs_is_string || lhs_is_class)
		) {
			const rhs = node.right_value;
			const rhs_is_bare_value = rhs.node_type === "value";

			// Eagerly reclaim the old owned value before overwriting (it
			// would otherwise leak — auto_free only runs at scope exit and
			// would miss this intermediate value). For a class var that
			// genuinely owns its current value, run the class's
			// `<Class>_destroy` first (it may print / free owned sub-fields);
			// nullable slots may be null, so guard with `if`. Object-level
			// aliases (`var q = p`, recorded in class_alias_vars) do NOT own
			// their current value — destroying it would reclaim the shared
			// instance — so for those keep the historical plain free() that
			// the existing alias tests rely on. An owner is detected via
			// scoped_declarations (current scope) OR class_vars (outer scope,
			// e.g. a loop body that resets scoped_declarations).
			//
			// BUT: if the LHS has itself been aliased (`var Box b = a; a =
			// ...`), the old value is still referenced by the alias `b`.
			// Eagerly freeing it would cause a use-after-free when the alias
			// is used next. Skip the free entirely — the old value leaks
			// (the C backend has no deferred-reclamation mechanism like
			// aarch64's anchor slots), but the alias remains valid.
			const lhs_is_alias = !!status.class_alias_vars?.has(lhs_name);
			const lhs_has_alias = !!status.aliased_class_sources?.has(lhs_name);
			if (lhs_has_alias) {
				// The old value is still referenced by an alias (`var Box b =
				// a; a = Box(99)`), so it must NOT be freed here. Transfer
				// ownership of the old instance to the alias(es): re-add their
				// declarations to scoped_declarations so the old value is
				// destroyed/freed exactly once at scope exit (the alias, being
				// in class_alias_vars, is otherwise never freed). Mirrors
				// aarch64's mark_anchor_destroy on the alias.
				const aliases = status.class_alias_source_map?.get(lhs_name) ?? [];
				for (const alias_decl of aliases) {
					const already = status.scoped_declarations.some((d) => d.name === alias_decl.name);
					if (!already) status.scoped_declarations.push(alias_decl);
					// Ownership of the old instance now rests with the alias:
					// set its runtime owns-flag so the (flag-guarded) scope-exit
					// destroy actually fires.
					const alias_flag = status.c_alias_owns_flags?.get(alias_decl.name);
					if (alias_flag !== undefined) {
						status.code += `${alias_flag} = 1;\n`;
					}
				}
			} else if (lhs_is_class && lhs_struct && !lhs_is_alias && (lhs_decl || lhs_in_class_vars)) {
				// Capture the old instance into a temp. With no live borrow
				// of it (the checker's `has_live_borrow`), reclaim it at this
				// statement's boundary — after the store, since the RHS may
				// read the old value — so its destroy runs where the value
				// dies: a WeakHandle to it reads null from here on, and a loop
				// frees each displaced instance per iteration. Mirrors
				// aarch64's eager reclamation.
				//
				// With a live borrow, defer to scope exit (build_auto_free
				// emits the deferred frees): freeing here would invalidate
				// borrows of the old value's fields — e.g.
				// `var Box b = h.c; h = Holder(...)` must keep `b` pointing at
				// the old Box until the scope ends. Mirrors aarch64's
				// anchor-slot deferred reclamation. The temp is a plain local
				// C pointer in this scope's block (not in scoped_declarations,
				// so it is freed exactly once).
				const id = (status.label_counter = (status.label_counter ?? 0) + 1);
				const temp = `_deferred_${id}`;
				const destroy_name = lhs_struct.name.startsWith(lhs_type!.name)
					? lhs_struct.name
					: lhs_type!.name;
				const is_nullable = !!lhs_type?.is_nullable;
				status.code += `struct ${destroy_name}* ${temp} = ${c_function_name(lhs_name)};\n`;
				const self_assign = rhs_is_bare_value && (rhs as ValueNode).value === lhs_name;
				if (!node.has_live_borrow && !self_assign) {
					const reclaim = `${destroy_name}_destroy(${temp}); free(${temp});`;
					status.pending_mv_owns_sets ??= [];
					status.pending_mv_owns_sets.push(is_nullable ? `if (${temp}) { ${reclaim} }` : reclaim);
				} else {
					if (!status.deferred_frees) status.deferred_frees = [];
					status.deferred_frees.push({ temp, struct_name: destroy_name, is_nullable });
				}
			} else if (lhs_is_class && lhs_is_alias && status.c_alias_owns_flags?.has(lhs_name)) {
				// Alias reassignment to a fresh instance (`q = R(3)` where
				// `var R q = p`): the alias only owns its value AFTER its first
				// reassignment, so free the old instance only when the runtime
				// owns-flag is set (a loop reassigning the alias reclaims every
				// former instance from iteration 2 on; iteration 1 leaves the
				// shared original for its owner). Then flag the alias as mv
				// and register its scope-exit destroy in the frame that DECLARED
				// it (not the current one — the reassignment may sit in a loop
				// body). Mirrors aarch64's alias_owns_flag + mark_anchor_destroy.
				// A TRAIT slot uses the trait's `<Trait>_destroy` shim (the
				// concrete type may vary); it has no `lhs_struct` (traits
				// aren't structs), so take the name from the declared type.
				// A REBORROWING RHS (a non-`owned_return` accessor like
				// `.at(i)`) keeps the alias a borrow: the new value is owned by
				// its container, so the owns-flag is left at 0 and the
				// flag-guarded scope-exit destroy never fires (an earlier
				// owned-reassignment registration stays, harmlessly guarded).
				const alias_destroy_name = lhs_struct?.name ?? lhs_type?.name;
				const rhs_is_reborrow =
					node.right_value.node_type === "access" &&
					(node.right_value as AccessNode).access.node_type === "access_func" &&
					!((node.right_value as AccessNode).access as AccessFunctionCallNode).owned_return;
				if (alias_destroy_name) {
					const flag = status.c_alias_owns_flags.get(lhs_name)!;
					status.code += `if (${flag}) { ${alias_destroy_name}_destroy(${c_function_name(lhs_name)}); free(${c_function_name(lhs_name)}); }\n`;
					status.code += `${flag} = ${rhs_is_reborrow ? 0 : 1};\n`;
					if (!rhs_is_reborrow) {
						const frame = status.alias_decl_frames?.get(lhs_name) ?? status.scoped_declarations;
						if (!frame.some((d) => d.name === lhs_name)) {
							const decl =
								lhs_decl ?? new DeclarationNode(node.start, "private", "var", lhs_name, lhs_type!);
							// The registration must carry the trait record so
							// auto_free's trait branch reclaims through the shim.
							if (!lhs_struct) decl.trait_class_trait = lhs_type?.name;
							frame.push(decl);
						}
					}
				}
			} else if (lhs_is_string) {
				// For a string with a non-bare RHS that may reference the LHS
				// (e.g. `s = f(s)` or `s = s + "x"`), compute the RHS into a
				// temp BEFORE freeing the old value to avoid use-after-free.
				if (lhs_is_string && !rhs_is_bare_value) {
					const id = (status.label_counter = (status.label_counter ?? 0) + 1);
					const temp = `_reassign_${id}`;
					// View RHS into an owned slot: value semantics —
					// materialize a length-bounded owned copy (a raw pair
					// store would alias borrowed memory, and clang rejects
					// nomen_view → nomen_string anyway).
					const rhs_is_view = is_view_value(node.right_value, status);
					// A match/switch/if lowers to a C `switch` STATEMENT — it
					// cannot ride as an initializer expression. Lower it the
					// way the declaration path does: declare the temp, let the
					// branches assign it through the return_assign join, then
					// free the displaced value and mv the temp in. Every
					// branch is forced to produce an owned copy (the temp may
					// receive a literal/borrow branch value, and the LHS stays
					// registered as a mv string for auto_free).
					const rhs_is_branching =
						node.right_value.node_type === "match" ||
						node.right_value.node_type === "switch" ||
						node.right_value.node_type === "if";
					if (rhs_is_branching && !rhs_is_view) {
						status.code += `nomen_string ${temp};\n`;
						const old_return_assign = status.return_assign;
						const old_join_owned = status.join_needs_owned_string;
						status.return_assign = temp;
						status.join_needs_owned_string = true;
						build_node(node.right_value, status);
						status.join_needs_owned_string = old_join_owned;
						status.return_assign = old_return_assign;
						status.code += `${string_displaced_free(status, lhs_name)}${c_function_name(lhs_name)} = ${temp};\n`;
						if (!status.heap_strings) status.heap_strings = new Set();
						status.heap_strings.add(lhs_name);
						return;
					}
					if (
						!rhs_is_view &&
						build_string_append(node.right_value, c_function_name(lhs_name), status)
					) {
						// (Reading it means it wasn't moved out, but a loop's flag may be stale.)
						const flag = status.c_mv_owns_flags?.get(lhs_name);
						if (flag) status.code += `${flag} = 0;\n`;
						return;
					}
					status.code += `nomen_string ${temp} = `;
					if (rhs_is_view) {
						c_materialize_view_string(node.right_value, status);
					} else {
						emit_rhs_value(node.right_value, nir_rhs, status);
					}
					status.code += `;\n${string_displaced_free(status, lhs_name)}${c_function_name(lhs_name)} = ${temp};\n`;
					if (rhs_is_view) {
						if (!status.heap_strings) status.heap_strings = new Set();
						status.heap_strings.add(lhs_name);
					}
					return;
				}
				status.code += string_displaced_free(status, lhs_name);
			}

			// A bare string LITERAL reassignment (`s = "abc"`): the variable keeps
			// mv a heap value — strdup the literal (mirroring the declaration
			// path's `var string s = "abc"` lowering) so the scope-exit auto_free
			// stays valid. The displaced old owned value was already freed above.
			// Without this, the raw rodata pointer is stored while auto_free still
			// frees it at scope exit (an invalid free / abort).
			const rhs_is_string_literal =
				lhs_is_string &&
				!node.swap &&
				rhs_is_bare_value &&
				(rhs as ValueNode).value.length >= 2 &&
				(rhs as ValueNode).value.startsWith('"') &&
				(rhs as ValueNode).value.endsWith('"');
			if (rhs_is_string_literal) {
				status.code += `${c_function_name(lhs_name)} = nomen_str_dup(`;
				emit_rhs_value(node.right_value, nir_rhs, status);
				status.code += `);\n`;
				return;
			}

			if (rhs_is_bare_value) {
				// RHS is a bare variable (alias). For classes, transfer
				// ownership: remove the SOURCE from whichever scope frame holds
				// it so it won't be freed at its scope exit (the LHS now owns
				// it). For strings this is ASSIGNMENT VALUE SEMANTICS: the LHS
				// receives an owned copy of the source's bytes (the old alias
				// lowering left the two variables sharing one heap block — the
				// source's scope-exit free dangled the LHS, and writes through
				// either name showed up in the other). The displaced old value
				// was already freed above; the LHS's declaration stays
				// registered and `heap_strings` marks it as mv so
				// auto_free frees the copy at scope exit.
				// Move-on-last-use: when the checker proved the source is
				// never read or written again, transfer the pair instead and
				// suppress the source's auto_free via moved_string_vars —
				// exactly one owner frees the bytes.
				if (lhs_is_class) {
					// `a = b swap Box(0)`: `b`'s current value transfers to `a`,
					// but `b` is revalidated with a fresh instance (the swap
					// expr), so it KEEPS ownership of that new value and must
					// stay registered for reclamation. Only remove the source
					// when there is no swap (a plain alias-mv `a = b`).
					if (!node.swap) {
						splice_decl_from_c_scopes(status, (rhs as ValueNode).value);
					}
				} else if (
					lhs_is_string &&
					!node.swap &&
					rhs.node_type === "value" &&
					is_view_value(rhs, status)
				) {
					// `s = v` (view into owned string slot): value semantics —
					// materialize a length-bounded owned copy. Must precede
					// the `is_moved` transfer below: a moved view owns nothing
					// to transfer. The old value was already freed above.
					status.code += `${c_function_name(lhs_name)} = `;
					c_materialize_view_string(rhs, status);
					status.code += `;\n`;
					if (!status.heap_strings) status.heap_strings = new Set();
					status.heap_strings.add(lhs_name);
					return;
				} else if (!node.swap && (rhs as ValueNode).is_moved) {
					// `s = mv t` (string): EXPLICIT ownership transfer. Splice
					// the source's decl from whichever scope frame holds it so
					// its scope-exit free is suppressed — the assignee owns the
					// bytes now (its own displaced value was already freed
					// above). Only when the source actually OWNS heap: a
					// literal-only/borrow-held source owns nothing, and marking
					// the assignee as owner would free rodata/container memory
					// at scope exit. Mirrors aarch64's heap_strings
					// delete(source)/add(target).
					const src_name = (rhs as ValueNode).value;
					if (string_var_owns_heap(status, src_name)) {
						// A source carrying a runtime moved flag (see
						// c_mv_owns_flags) keeps its declaration in the frame and
						// sets the flag instead of splicing: a CONDITIONAL
						// transfer (`if polled != prev { prev = mv polled }`)
						// leaves the not-taken path owning the bytes, and the
						// splice dropped its scope-exit free there (one leak per
						// skipped iteration in a loop). The flag-guarded free
						// reclaims only when the move did not happen. Mirrors the
						// value-struct donor arm above and the aarch64
						// mark_local_moved_flag transfer.
						const src_flag = status.c_mv_owns_flags?.get(src_name);
						if (src_flag !== undefined) {
							if (!status.pending_mv_owns_sets) status.pending_mv_owns_sets = [];
							status.pending_mv_owns_sets.push(`${src_flag} = 1;`);
						} else {
							splice_decl_from_c_scopes(status, src_name);
						}
						if (!status.heap_strings) status.heap_strings = new Set();
						status.heap_strings.add(lhs_name);
						// Fall through: the plain `lhs = rhs` pair store completes
						// the transfer.
					} else {
						// A moved donor whose heap ownership the predicate cannot
						// see (a concat-initialized local, a rodata-backed global)
						// must NOT transfer: the plain store would alias the
						// donor's bytes while BOTH slots' scope-exit frees fire
						// (the rodata-fold+move stale-free). The LHS takes a dup
						// and the donor keeps its own free.
						const deref = status.function_ref_params?.has(src_name) ? "*" : "";
						status.code += `${c_function_name(lhs_name)} = nomen_str_dup(${deref}${c_function_name(src_name)});\n`;
						if (!status.heap_strings) status.heap_strings = new Set();
						status.heap_strings.add(lhs_name);
						return;
					}
				} else if (should_value_copy_string_assign(node)) {
					const src_value = rhs as ValueNode;
					const src_can_move =
						(node as AssignmentNode).last_use_move === true &&
						move_on_last_use_enabled() &&
						string_var_owns_heap(status, src_value.value);
					status.code += `${c_function_name(lhs_name)} = `;
					if (src_can_move) {
						if (!status.moved_string_vars) status.moved_string_vars = new Set();
						status.moved_string_vars.add(src_value.value);
						status.code += `${c_function_name(src_value.value)};\n`;
					} else {
						const deref = status.function_ref_params?.has(src_value.value) ? "*" : "";
						status.code += `nomen_str_dup(${deref}${c_function_name(src_value.value)});\n`;
					}
					if (!status.heap_strings) status.heap_strings = new Set();
					status.heap_strings.add(lhs_name);
					return;
				}
			}
			// Fall through: the normal path emits `lhs = rhs`.
		}
	}

	// Struct (non-class, non-string) variable reassignment. Two cases:
	// 1. `b = mv a` — ownership transfers from a to b. Remove the source `a`
	//    from scoped_declarations so it won't be destroyed at scope exit (b
	//    owns the data now and is destroyed instead).
	// 2. `k = k.new(1)` (no mv) — the result may alias the source's buffer
	//    due to the self-vs-_self struct-by-value bug (methods modify through
	//    the pointer, not the local copy). Remove the LHS from
	//    scoped_declarations to avoid destroying a potentially-corrupted
	//    buffer at scope exit. This leaks but is safe.
	if (!node.operator && node.left_value.node_type === "value") {
		const lhs_name = (node.left_value as ValueNode).value;
		// Search every scope frame — the LHS may be declared in an outer
		// scope when the reassignment sits inside an if/loop branch.
		const lhs_hit = find_decl_in_c_scopes(status, lhs_name);
		const lhs_global = struct_global_named(lhs_name, status);
		const lhs_decl = lhs_hit ? lhs_hit.frame[lhs_hit.index] : lhs_global?.decl;
		// The new value belongs to another variable, so it isn't freed here.
		const disown = () => {
			if (lhs_global) (status.pending_mv_owns_sets ??= []).push(`${lhs_global.flag} = 1;`);
			else if (lhs_hit) lhs_hit.frame.splice(lhs_hit.index, 1);
		};
		if (lhs_decl) {
			const lhs_struct = lhs_decl.type?.name
				? structs_named(status.structs, lhs_decl.type.name).find(
						(s) => !s.is_simple_type && !s.is_class,
					)
				: null;
			const lhs_mono = lhs_decl.type ? mono_type_name(lhs_decl.type) : undefined;
			const lhs_mono_struct = lhs_mono
				? structs_named(status.structs, lhs_mono).find(
						(s) => !s.is_simple_type && !s.is_class && !s.is_generic,
					)
				: null;
			if (lhs_struct || lhs_mono_struct) {
				const rhs = node.right_value;
				// A base-seeded struct literal (`m = [ .. mv x, f = v ]`) is a
				// FRESH value (a copy of the base + overrides) — it discards the
				// old `m` exactly like a fresh constructor, and its synthesized
				// override assignments run through the field-write paths below
				// the copy.
				const rhs_is_base_literal =
					rhs.node_type === "anon_struct" ||
					(rhs.node_type === "func_call" &&
						!!(rhs as import("../nodes/FunctionCallNode.ts").default).field_overrides?.length);
				if (rhs.node_type === "value" && (rhs as ValueNode).is_moved) {
					// `b = mv a` — ownership transfers from `a` to `b`. The OLD
					// `b` value is being discarded, so eagerly reclaim its
					// resources (e.g. `b`'s old Buffer) first. Then remove the
					// SOURCE `a` from whichever scope frame holds it (it may be
					// declared in an OUTER scope) so it won't be freed at its
					// own scope exit (b owns the data now and is freed instead).
					// Mirrors aarch64's mv-ownership transfer.
					const move_struct_type = lhs_mono_struct ?? lhs_struct;
					if (move_struct_type) {
						release_recorded_string_fields(status, move_struct_type, lhs_name);
						if (struct_needs_destroy_by_name(move_struct_type.name, status)) {
							emit_displaced_destroys(status, move_struct_type, lhs_name);
						}
					}
					// An owning value-struct donor with a runtime moved flag
					// (see c_mv_owns_flags) keeps its declaration in the frame
					// and sets the flag instead of splicing: a CONDITIONAL
					// transfer (`if cond { b = mv a; break } continue`) leaves
					// the not-moved path owning the value, and the splice would
					// drop its reclaim there (the loop-continue leak). The
					// flag-guarded free reclaims only when the move did not
					// happen. Mirrors the `f(mv x)` call-arg path in
					// build_function_call_node.
					const mv_donor_name = (rhs as ValueNode).value;
					const mv_donor_flag = status.c_mv_owns_flags?.get(mv_donor_name);
					const mv_donor_use_flag =
						!!mv_donor_flag &&
						move_struct_type?.is_owning === true &&
						!move_struct_type.name.startsWith("_Tuple_") &&
						!move_struct_type.name.startsWith("_Anon_") &&
						!node.swap;
					if (mv_donor_use_flag) {
						if (!status.pending_mv_owns_sets) status.pending_mv_owns_sets = [];
						status.pending_mv_owns_sets.push(`${mv_donor_flag} = 1;`);
					} else {
						splice_decl_from_c_scopes(status, mv_donor_name);
					}
				} else if (rhs_is_base_literal) {
					// The literal's bytes overwrite `m` without ever flowing
					// through a constructor call, so the displaced value's
					// recorded heap string fields must be released here (and the
					// records dropped — the post-copy field values are the
					// base's, and a stale record would free rodata at the next
					// displaced-free or at scope exit). `m` stays registered so
					// the NEW value's fields are reclaimed at scope exit.
					// STRUCT_PLAN_3 B1 cutover: an OWNING struct's string fields
					// are uniformly heap and never recorded — the record
					// release frees nothing, so the displaced value's fields
					// must be destroyed EAGERLY here, before the base copy (or
					// the override store's displaced free, which hits the NEW
					// value's seed) overwrites the only pointers to them. The
					// check-time-rewritten ctor-call base (`[ .. R(x), f = v ]`
					// → a func_call with field_overrides) is a FRESH value, and
					// an anon-literal base's field stores took the mv
					// lowering (strdup) — neither aliases the displaced value.
					const struct_type = lhs_mono_struct ?? lhs_struct;
					if (struct_type) {
						release_recorded_string_fields(status, struct_type, lhs_name);
						if (
							owns_strings_uniformly(struct_type) &&
							!rhs_references_var(node, lhs_name) &&
							struct_needs_destroy_by_name(struct_type.name, status)
						) {
							emit_displaced_destroys(status, struct_type, lhs_name);
						}
					}
					// A `mv` base (`m = [ .. mv x, f = v ]`) transfers the
					// base's bytes to the destination — remove the donor from its
					// scope frame so its scope-exit destroy doesn't free them too
					// (mirrors the `b = mv a` arm above).
					const lit_base =
						rhs.node_type === "anon_struct" ? (rhs as AnonStructNode).base : undefined;
					if (lit_base?.node_type === "value" && (lit_base as ValueNode).is_moved) {
						splice_decl_from_c_scopes(status, (lit_base as ValueNode).value);
					}
				} else {
					// Non-mv struct reassignment.
					//
					// When the RHS is a FRESH constructor (`a = List<int>()`,
					// `Box(5)`) — a call that allocates a brand-new instance and
					// does NOT alias another variable's buffer — the OLD value is
					// genuinely discarded, so eagerly reclaim its resources here
					// and KEEP the variable in scoped_declarations so its (new)
					// final value is freed at scope exit. This mirrors aarch64's
					// eager reclaim on non-borrow reassignment and fixes the
					// cross-instance replacement leak.
					//
					// Otherwise (method calls, including `a = a.new(...)` and
					// `k = k2.new(3)`) the returned struct is a by-value copy of
					// the receiver's buffer, which ALIASES that variable's
					// backing store. Freeing it at scope exit would double-free
					// the shared buffer, so DROP the variable from
					// scoped_declarations (the original safe behaviour): the
					// aliased source owns and frees the buffer, and the method's
					// internal realloc frees any intermediate block. This trades
					// a (safe) leak for avoiding a crash.
					const struct_type = lhs_mono_struct ?? lhs_struct;
					const needs_destroy = struct_type
						? struct_needs_destroy_by_name(struct_type.name, status)
						: false;
					// A plain free-function call (`list = make_list()`) — a
					// func_call node with no receiver — returns a FRESH owned
					// value (a factory result), not an alias of another
					// variable's buffer. Treat it like a fresh constructor:
					// eagerly reclaim the discarded old value and KEEP the
					// variable so its new value is freed at scope exit.
					const rhs_is_free_factory =
						node.right_value.node_type === "func_call" &&
						(!rhs_references_var(node, lhs_name) ||
							(struct_type?.is_owning === true &&
								!(node.right_value as FunctionCallNode).params.some(
									(p) => p.node_type === "value" && (p as ValueNode).is_moved,
								)));
					// A `mv out T` METHOD (`t = t2.start()`, `l = l2.pop()`) —
					// STRUCT_PLAN_3 Phase R tranche 2: an owned method return is
					// an ownership TRANSFER of a value the callee owns, never an
					// alias of any variable's buffer — the same fresh-value
					// classification, and it takes precedence over the
					// self-method arm (the receiver's storage was consumed or
					// left untouched; the returned value is the caller's to
					// destroy).
					const rhs_is_owned_method_return =
						node.right_value.node_type === "access" &&
						(node.right_value as AccessNode).access.node_type === "access_func" &&
						!!((node.right_value as AccessNode).access as AccessFunctionCallNode).owned_return;
					// The deep-copy call (`p = p1.copy()` — the synthesized struct
					// copy or the List/Map/Set library copy) is a fresh value too:
					// it borrows its receiver and returns independently-owned
					// state, so it aliases no variable's buffer. Without this
					// the shape fell to the aliasing arms — `p2 = p1.copy()`
					// spliced the variable (the fresh copy's heap state leaked at
					// scope exit) and `p = p.copy()` kept the variable without
					// ever reclaiming the displaced value (the old state leaked).
					const rhs_is_fresh_copy = !node.swap && is_fresh_copy_call(node.right_value);
					// `k = ow(n) ?? Ow("d")`: a `mv` struct is handed over by
					// whichever side is taken (the checker rejects a borrow).
					const rhs_is_owned_choice =
						node.right_value.node_type === "op" &&
						["??", "!!", "p!"].includes((node.right_value as OperationNode).op) &&
						struct_type?.is_owning === true &&
						!rhs_references_var(node, lhs_name);
					// A field moved out (`c = mv l.a swap …`, or a partial move
					// `c = mv l.a`) hands over the field's value: the source no
					// longer owns it, so it is fresh to the variable — which must
					// keep its scope-exit destroy (splicing it leaked the value).
					const rhs_is_field_move =
						node.right_value.node_type === "access" &&
						(node.right_value as AccessNode).access.node_type === "access_field" &&
						(!!node.swap || !!(node.right_value as AccessNode).partial_move);
					if (
						is_fresh_constructor(node, status) ||
						rhs_is_free_factory ||
						rhs_is_owned_method_return ||
						rhs_is_owned_choice ||
						rhs_is_fresh_copy ||
						rhs_is_field_move
					) {
						// A call that may READ the displaced value (`p = p.copy()`,
						// `p = f(p.name)`): materialize the result into a temp BEFORE
						// the displaced reclaim (the `s = s + "x"` treatment), then
						// reclaim, then store. Freeing before the call would hand it
						// freed fields.
						const temp =
							!node.swap && struct_type && call_may_read_old_value(node.right_value)
								? `_tcopy_${(status.label_counter = (status.label_counter ?? 0) + 1)}`
								: undefined;
						if (temp) {
							status.code += `{ struct ${struct_type!.name} ${temp} = `;
							emit_rhs_value(node.right_value, nir_rhs, status);
							status.code += `;\n`;
						}
						// Fresh constructor / factory / owned method return:
						// eagerly reclaim the discarded old value, then keep the
						// variable for a scope-exit free of the new value.
						if (struct_type) {
							release_recorded_string_fields(status, struct_type, lhs_name);
							// A fresh CONSTRUCTOR (`p = Pair("y")`) seeds the string
							// fields whose defaults are non-literal heap expressions
							// — record them so scope exit frees the evaluated default
							// and a displaced store sees old_was_heap. OVERRIDDEN
							// fields are skipped: the explicit displaced free ahead
							// of the override stores reclaims their seed.
							if (
								node.right_value.node_type === "func_call" &&
								(node.right_value as FunctionCallNode).name === struct_type.name
							) {
								const overridden = new Set(
									(node.right_value as FunctionCallNode).field_overrides?.map((o) => o.name) ?? [],
								);
								record_ctor_heap_default_fields(
									lhs_name,
									struct_type,
									status,
									(seed) => is_owned_heap_temp(seed, status),
									overridden,
								);
							}
						}
						if (needs_destroy) emit_displaced_destroys(status, struct_type!, lhs_name);
						if (temp) {
							status.code += `${c_function_name(lhs_name)} = ${temp};\n}\n`;
							if (!status.c_field_override_depth) status.c_stmt_ends_block = true;
							return;
						}
					} else if (is_self_method_call(node, lhs_name)) {
						// `a = a.new(...)`: the method reuses/reallocs the
						// variable's own buffer in place, so KEEP the variable
						// (no eager free — that would be a use-after-free) and
						// let scope-exit free the final buffer once.
					} else if (!rhs_references_var(node, lhs_name)) {
						// Method/func call on ANOTHER variable whose result does
						// NOT reference `lhs` (`k = k2.new(3)`): the old `lhs`
						// value is genuinely discarded (the new value aliases the
						// OTHER variable's buffer), so eagerly reclaim the old
						// value, then DROP `lhs` from its scope frame so
						// scope-exit doesn't double-free the shared (aliased)
						// buffer.
						if (needs_destroy) emit_displaced_destroys(status, struct_type!, lhs_name);
						disown();
					} else {
						// Method/func call that references `lhs` as an argument
						// (`k = f(k)` returning `k` by value): eagerly freeing the
						// old value would be a use-after-free (the RHS reads it).
						// Drop the variable (original safe behaviour) — the
						// result aliases `lhs`'s buffer, so no scope-exit free.
						disown();
					}
				}
			}
		}
	}

	status.code += ``;

	// A `ref string` param reassignment (`s = …` inside `func f = (ref string
	// s)`) writes through to the CALLER's storage, whose ownership tracking
	// (scoped_declarations / auto_free) assumes the slot may own a heap value
	// and frees it at scope exit. Storing a non-mv value (a rodata literal
	// or another variable's string) would make that free invalid. Mirror the
	// struct-string-field lowering: a fresh-heap RHS (every string-returning
	// call on this backend) is stored directly; anything else is strdup'd so
	// the slot keeps mv a heap copy. The displaced old value leaks — the
	// callee can't know whether the caller's slot was owned (conditional
	// writes make an eager free unsound), mirroring
	// drop_self_written_string_field_records' convention.
	if (!node.operator && !node.swap && node.left_value.node_type === "value") {
		const lhs_name = (node.left_value as ValueNode).value;
		const lhs_type = type_from_value_node(node.left_value);
		const lhs_is_ref_string_param =
			lhs_type?.name === "string" &&
			!lhs_type.is_array &&
			!!status.function_ref_params?.has(lhs_name) &&
			!status.ref_class_params?.has(lhs_name) &&
			// An ELEMENT BORROW local (`ref string s = list.at(i)`) is also in
			// function_ref_params, but its slot is container-OWNED — it takes
			// the reclaiming slot store below, not the param's leak convention.
			// (`for ref` items stay here: the loop_borrowed arm inside handles
			// their owned array rows.)
			!status.ref_slot_vars?.has(lhs_name);
		if (lhs_is_ref_string_param) {
			const fresh_heap = is_owned_heap_temp(node.right_value, status);
			// (`s = null` for a `ref string?`.)
			const is_null =
				node.right_value.node_type === "value" && (node.right_value as ValueNode).value === "null";
			const emit_value = () => {
				if (is_null) {
					status.code += `(nomen_string){0, 0}`;
					return;
				}
				if (!fresh_heap) status.code += `nomen_str_dup(`;
				emit_rhs_value(node.right_value, nir_rhs, status);
				if (!fresh_heap) status.code += `)`;
			};
			const loop_borrowed = !!status.loop_ref_borrow_items?.has(lhs_name);
			// (A parameter stored to more than once: what this function put there
			// before is freed, the caller's own string isn't.)
			const entry = status.ref_string_entries?.get(lhs_name);
			if (loop_borrowed || entry) {
				// A `for ref` item aliases an OWNED array row (the literal
				// initializer strdup'd each row), so the store must reclaim
				// the displaced row — but only AFTER the RHS evaluates (the
				// RHS may read the item: `x = x.replace_first(...)`), so
				// materialize the new value into a temp first, then swap.
				// No runtime owns-flag: with the item a pointer to the slot
				// itself, the store is immediate — there is nothing deferred.
				const saved = begin_code_scratch(status);
				build_node(node.left_value, status);
				const slot = end_code_scratch(status, saved);
				// The caller's own string stays the caller's: append to a copy.
				const own = entry
					? `if ((${slot}).ptr == ${entry}) ${slot} = nomen_str_dup(${slot});\n`
					: "";
				if (build_string_append(node.right_value, slot, status, own)) return;
				const tmp = `_store_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
				status.code += `nomen_string ${tmp} = `;
				emit_value();
				status.code += `;\n`;
				if (entry) status.code += `if (${c_function_name(lhs_name)}->ptr != ${entry}) `;
				status.code += `free((`;
				build_node(node.left_value, status);
				status.code += `).ptr);\n`;
				build_node(node.left_value, status);
				status.code += ` = ${tmp};\n`;
				return;
			}
			build_node(node.left_value, status);
			status.code += ` = `;
			emit_value();
			status.code += `;\n`;
			return;
		}
	}

	// `ref` OWNING-STRUCT param reassignment (`h = Holder(...)` where h is
	// `struct T *` — a pointer to the caller's INLINE storage): the store
	// lands in the caller's value slot, so the displaced instance's owned
	// resources (its Box/List/string fields) must be reclaimed before the
	// overwrite — destroy only, no free (the storage is the caller's frame,
	// never freed here). Mirrors the class double-pointer path above, which
	// destroys AND frees because a class instance is its own malloc.
	if (
		!node.operator &&
		!node.swap &&
		!node.displaced_is_alias &&
		node.left_value.node_type === "value"
	) {
		const lhs_name = (node.left_value as ValueNode).value;
		if (
			status.function_ref_params?.has(lhs_name) &&
			!status.ref_class_params?.has(lhs_name) &&
			!status.ref_trait_params?.has(lhs_name) &&
			!status.heap_array_vars?.has(lhs_name)
		) {
			const lhs_type = type_from_value_node(node.left_value);
			if (lhs_type?.name && !lhs_type.is_array && lhs_type.name !== "string") {
				const mono = mono_type_name(lhs_type);
				const destroy_struct = structs_named(status.structs, mono).find((s) => !s.is_generic);
				if (
					destroy_struct &&
					(has_destroy(destroy_struct) || struct_needs_auto_destroy(destroy_struct, status))
				) {
					if (rhs_references_var(node, lhs_name) && !displaced_after.has(node)) {
						// The RHS reads the param (`body = body.field("x")`):
						// destroying first would hand it freed fields. Keep
						// the displaced bytes, store the new value, then
						// destroy the kept copy.
						const kept = `_displaced_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
						status.code += `struct ${mono} ${kept} = *${c_function_name(lhs_name)};\n`;
						displaced_after.add(node);
						build_assignment_node(node, status, nir_rhs, nir_swap);
						displaced_after.delete(node);
						status.code += `;\n${mono}_destroy(&${kept})`;
						return;
					}
					// The param IS the pointer to the caller's displaced
					// instance — pass the pointer, not a by-value deref (a
					// `struct T` does not convert to the destroy's `T *`).
					if (!displaced_after.has(node))
						status.code += `${mono}_destroy(${c_function_name(lhs_name)});\n`;
				}
			}
		}
	}

	// Ref-local reassignment (`current = otherVar`): repoint the pointer
	// rather than writing through it. A `var ref` local is emitted as a C
	// pointer, so `current = &otherVar` makes it alias the new variable.
	// EXCEPTION — an ELEMENT BORROW local (slot-load-initialized, the
	// `ref_slot_vars` set): the alias names a container SLOT, so a store
	// must land IN the slot (`*v = 10`, `*v = List_int_init()`) —
	// repointing at an rvalue would strand the borrow.
	if (
		!node.operator &&
		node.left_value.node_type === "value" &&
		status.ref_local_vars?.has((node.left_value as ValueNode).value)
	) {
		const lhs_name = (node.left_value as ValueNode).value;
		const lhs_type = status.variable_types?.get(lhs_name);
		// The STRING slot store (`ref string s = list.at(i)`, then `s = …`):
		// the slot holds a fat, container-OWNED pair, so the store writes
		// through with the strdup-and-free-old slot discipline — the new pair
		// is materialized into a temp FIRST (the RHS may read the alias:
		// `s = s.replace_first(...)` reads the old pair), then the displaced
		// pair is freed and the temp stored. The displaced free is
		// unconditionally sound here — List/Map slots own their elements
		// (push/set dup) — unlike a `ref string` param, whose caller-side
		// ownership the callee cannot know (that store leaks instead).
		if (
			status.ref_slot_vars?.has(lhs_name) === true &&
			!!lhs_type &&
			!lhs_type.is_array &&
			lhs_type.name === "string"
		) {
			if (build_string_append(node.right_value, `*${c_function_name(lhs_name)}`, status)) return;
			const fresh_heap = is_owned_heap_temp(node.right_value, status);
			const tmp = `_store_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			status.code += `nomen_string ${tmp} = `;
			if (!fresh_heap) {
				status.code += `nomen_str_dup(`;
			}
			emit_rhs_value(node.right_value, nir_rhs, status);
			if (!fresh_heap) {
				status.code += `)`;
			}
			status.code += `;\n`;
			status.code += `free((*${c_function_name(lhs_name)}).ptr);\n`;
			status.code += `*${c_function_name(lhs_name)} = ${tmp};\n`;
			return;
		}
		// Every other slot borrow stores into the slot too — a scalar, or a
		// whole struct (`v = List<int>()`): the ref-param path above already
		// destroyed the displaced value (or kept it aside when the RHS reads
		// the alias), so the new value replaces it in place.
		const is_slot_store =
			status.ref_slot_vars?.has(lhs_name) === true && !!lhs_type && !lhs_type.is_array;
		if (is_slot_store) {
			status.code += `*${c_function_name(lhs_name)} = `;
			build_node(node.right_value, status);
			status.code += `;\n`;
			// `v = mv fresh`: the slot owns the donor's bytes now, so the
			// donor's scope exit must not destroy them (its moved flag, or
			// drop its declaration from the frame — as the ordinary mv store).
			const rhs = node.right_value;
			if (rhs.node_type === "value" && (rhs as ValueNode).is_moved) {
				const donor = (rhs as ValueNode).value;
				const donor_flag = status.c_mv_owns_flags?.get(donor);
				if (donor_flag) {
					status.pending_mv_owns_sets ??= [];
					status.pending_mv_owns_sets.push(`${donor_flag} = 1;`);
				} else {
					splice_decl_from_c_scopes(status, donor);
				}
			}
			return;
		}
		status.code += `${c_function_name(lhs_name)} = &`;
		build_node(node.right_value, status);
		status.code += `;\n`;
		return;
	}

	// Reassignment of an enum-with-data LOCAL with owned payloads: the old
	// value's payload is owned heap state — a string payload is a strdup'd
	// copy, a mv-struct payload owns its fields (case construction
	// transferred them). Free/destroy it (tag-guarded) before the store
	// overwrites it. Scope-exit auto-free only reclaims the FINAL value, so
	// a displaced payload would otherwise leak. Enum fields inside containers
	// are not covered (their destroy doesn't walk payloads yet).
	if (!node.operator && !node.swap && node.left_value.node_type === "value") {
		const lhs_name = (node.left_value as ValueNode).value;
		const rhs_is_same_var =
			node.right_value.node_type === "value" && (node.right_value as ValueNode).value === lhs_name;
		const decl = status.scoped_declarations.find((d) => d.name === lhs_name);
		const ref_param = status.function_ref_params?.has(lhs_name)
			? status.current_function?.params.find((p) => p.name === lhs_name)
			: undefined;
		const lhs_type = decl?.type || status.variable_types?.get(lhs_name) || ref_param?.type;
		const enum_node =
			lhs_type && !lhs_type.is_array
				? status.enums.find((e) => e.name === mono_type_name(lhs_type))
				: undefined;
		if (!rhs_is_same_var && enum_node?.has_associated_data) {
			const cname = ref_param ? `(*${c_function_name(lhs_name)})` : c_function_name(lhs_name);
			for (const c of enum_node.cases) {
				for (const p of c.params) {
					if (p.type.name !== "string") {
						const p_struct = enum_payload_destroy_struct(p, status);
						if (!p_struct) continue;
						status.code += `if (${cname}.tag == ${enum_node.name}_${c.name}) {\n`;
						emit_struct_destroys(status, p_struct, `${cname}._data._${c.name}.${p.name}`);
						status.code += `}\n`;
						continue;
					}
					status.code += `if (${cname}.tag == ${enum_node.name}_${c.name}) { free(${cname}._data._${c.name}.${p.name}.ptr); }\n`;
				}
			}
		}
	}

	// BASE↔CASE enum conversion assignment (PERF_PLAN item 13(3), stamped by
	// check_assignment_node): build the value into a temp of its own type,
	// copy the CASE-SIZE prefix (the case mono's layout — tag + its payload —
	// is a byte-prefix of the parent's), and move-zero the temp so exactly
	// one owner remains. The displaced-payload frees above already reclaimed
	// the LHS's previous value (tag-guarded).
	if (node.enum_case_conversion && node.left_value.node_type === "value") {
		const lhs_name = (node.left_value as ValueNode).value;
		const rhs_type = type_from_value_node(node.right_value);
		const src_c = rhs_type?.name ? c_type(rhs_type.name) : undefined;
		if (src_c) {
			const id = (status.label_counter = (status.label_counter ?? 0) + 1);
			const temp = `_cconv_${id}`;
			status.code += `{ ${src_c} ${temp} = `;
			build_node(node.right_value, status);
			status.code += `;\n`;
			status.code += `memcpy(&${c_function_name(lhs_name)}, &${temp}, sizeof(${src_c}));\n`;
			status.code += `memset(&${temp}, 0, sizeof(${src_c}));\n}\n`;
			if (!status.c_field_override_depth) status.c_stmt_ends_block = true;
			return;
		}
	}

	// A custom `#init`'s write to a DEFAULTED `self.<field>` displaces the
	// seeded default; a heap-mv default must be reclaimed ahead of the
	// raw pair store (value-struct self writes skip the ownership-normalized
	// lowering, so nothing else frees it). The first write only — later
	// writes displace values whose ownership the init cannot know.
	if (
		!node.operator &&
		node.left_value.node_type === "access" &&
		(node.left_value as AccessNode).access.node_type === "access_field" &&
		(node.left_value as AccessNode).target.node_type === "value" &&
		((node.left_value as AccessNode).target as ValueNode).value === "self" &&
		status.current_function?.name === "#init" &&
		claim_init_default_seed_reclaim(
			status,
			((node.left_value as AccessNode).access as AccessFieldNode).name,
			(expr) => is_owned_heap_temp(expr, status),
		)
	) {
		const saved_seed_len = begin_code_scratch(status);
		build_node(node.left_value, status);
		const seed_access = end_code_scratch(status, saved_seed_len);
		status.code += `free(${seed_access}.ptr);\n`;
	}

	build_node(node.left_value, status);
	if (node.operator) {
		status.code += ` ${node.operator.slice(0, -1)}= `;
	} else {
		status.code += " = ";
	}
	// A literal `null` stored into a fat string slot zero-initializes the
	// pair (the checker only accepts `null` for a nullable type, so `.ptr`
	// is NULL and every free stays a valid no-op). Matches the declaration
	// path's `= {0, 0}` and the return path's `(nomen_string){0,0}`: a bare
	// `0` would be a C type error (nomen_string is a struct).
	const null_store_lhs_type =
		node.left_value.node_type === "value"
			? status.scoped_declarations.find((d) => d.name === (node.left_value as ValueNode).value)
					?.type || status.variable_types?.get((node.left_value as ValueNode).value)
			: undefined;
	const rhs_is_null_string_store =
		!node.operator &&
		node.right_value.node_type === "value" &&
		(node.right_value as ValueNode).value === "null" &&
		null_store_lhs_type?.name === "string" &&
		!null_store_lhs_type.is_view &&
		!null_store_lhs_type.is_array;
	if (rhs_is_null_string_store) {
		status.code += `(nomen_string){0, 0}`;
	} else {
		emit_rhs_value(node.right_value, nir_rhs, status);
	}
	// `x = T(...) + [ ... ]`: apply the named-field overrides to the LHS
	// after the construction. Only a simple variable LHS is handled here;
	// field-target overrides in assignment are an edge case.
	if (node.left_value.node_type === "value" && has_field_overrides(node.right_value)) {
		const lname = (node.left_value as ValueNode).value;
		// An OVERRIDE-CONSTRUCTOR base (the checker rewrote
		// `[ .. T(x), f = v ]` onto the ctor call) seeded each overridden
		// field with the field's DEFAULT expression — a non-literal default
		// was evaluated fresh at construction and is owned by the struct
		// alone (the base-literal branch above dropped any stale records),
		// so the override store would orphan it. Reclaim it first. A
		// FORWARDED base keeps the status quo (borrow semantics).
		const rhs_call =
			node.right_value.node_type === "func_call"
				? (node.right_value as FunctionCallNode)
				: undefined;
		if (rhs_call?.field_overrides?.length && rhs_call.name === rhs_call.type?.name) {
			const override_struct = structs_named(status.structs, rhs_call.name).find(
				(s) => !s.is_simple_type && !s.is_class,
			);
			if (override_struct) {
				// The base-copy statement is still unclosed (the override
				// emitter's terminator closes it) — close it here so the frees
				// land as statements, and skip the duplicate terminator below.
				status.code += `;\n`;
				// B1 cutover: an OWNING struct's override store takes the
				// ownership-normalized lowering (strdup + unconditional
				// displaced free), so the explicit seed reclaim here would
				// double-free — only non-mv structs need it.
				if (!owns_strings_uniformly(override_struct)) {
					for (const name of override_displaced_string_fields(
						override_struct,
						rhs_call.field_overrides,
						(expr) => is_owned_heap_temp(expr, status),
					)) {
						status.code += `free(${lname}.${name}.ptr);\n`;
					}
				}
			}
		}
		emit_field_overrides(
			lname,
			node.right_value,
			build_node,
			status,
			rhs_call?.field_overrides?.length && rhs_call.name === rhs_call.type?.name ? "" : ";\n",
			";\n",
		);
	}

	if (node.swap) {
		status.code += `;\n`;
		status.code += `{ `;
		build_node(node.right_value, status);
		status.code += ` = `;
		emit_rhs_value(node.swap, nir_swap, status);
		status.code += `; }\n`;
	}
}

/**
 * The string fields of a tuple local that owns all of them
 * (tuple_local_owned_fields), or undefined.
 */
export function owned_tuple_local(name: string, status: BuildStatus): string[] | undefined {
	const hit = find_decl_in_c_scopes(status, name);
	const decl = hit?.frame[hit.index];
	return decl ? tuple_local_owned_fields(decl, status) : undefined;
}

/** The string fields recorded as owned by the tuple local `name`. */
export function recorded_tuple_fields(status: BuildStatus, name: string): Set<string> {
	const owned = new Set<string>();
	for (const key of status.heap_string_fields ?? []) {
		if (key.startsWith(`${name}.`)) {
			owned.add(key.slice(name.length + 1));
		}
	}
	return owned;
}

/**
 * Hand a moved tuple local's owned strings to their new owner: drop its
 * records and its scope-exit cleanup. A payload binding the match handed
 * out (`moves_payload`) has neither.
 */
export function release_tuple_donor(value: BaseNode, status: BuildStatus): void {
	if (value.node_type !== "value") return;
	const donor = value as ValueNode;
	if (!donor.is_moved || donor.moves_payload) return;
	const name = String(donor.value);
	for (const key of Array.from(status.heap_string_fields ?? [])) {
		if (key.startsWith(`${name}.`)) status.heap_string_fields!.delete(key);
	}
	splice_decl_from_c_scopes(status, name);
	if (!status.moved) status.moved = new Set();
	status.moved.add(name);
}

/**
 * A whole store into a tuple local that owns every string field
 * (tuple_local_owned_fields): build the value into a temp (it may read the
 * local), copy the fields it doesn't hand over, free the displaced strings,
 * then store. Branches are joined first (above) and arrive here as a moved
 * temp.
 */
function emit_owned_tuple_store(
	node: AssignmentNode,
	status: BuildStatus,
	nir_rhs: NirExpr | null | undefined,
): boolean {
	if (node.operator || node.swap || node.left_value.node_type !== "value") return false;
	const rhs = node.right_value;
	if (is_branch_expression(rhs)) return false;
	const lhs_name = (node.left_value as ValueNode).value;
	if (rhs.node_type === "value" && (rhs as ValueNode).value === lhs_name) return false;
	const fields = owned_tuple_local(lhs_name, status);
	if (!fields) return false;
	const hit = find_decl_in_c_scopes(status, lhs_name)!;
	const struct_name = hit.frame[hit.index].type.name;
	const copies = tuple_store_copies(
		rhs,
		fields,
		status.heap_strings,
		(name) => recorded_tuple_fields(status, name),
		true,
	);
	const lhs = c_function_name(lhs_name);
	const temp = `_tst_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	const free_fn = status.audit ? "nomen_free_wrap" : "free";
	status.code += `{ struct ${struct_name} ${temp} = `;
	emit_rhs_value(rhs, nir_rhs, status);
	status.code += `;\n`;
	for (const f of copies) status.code += `${temp}.${f} = nomen_str_dup(${temp}.${f});\n`;
	for (const f of fields) status.code += `${free_fn}((void *)${lhs}.${f}.ptr);\n`;
	status.code += `${lhs} = ${temp};\n}\n`;
	release_tuple_donor(rhs, status);
	if (!status.heap_string_fields) status.heap_string_fields = new Set();
	for (const f of fields) status.heap_string_fields.add(`${lhs_name}.${f}`);
	if (!status.c_field_override_depth) status.c_stmt_ends_block = true;
	return true;
}

/** Build a node into a scratch buffer, then return the emitted text. */
function capture_build(node: any, status: BuildStatus): string {
	const saved = begin_code_scratch(status);
	build_node(node, status);
	return end_code_scratch(status, saved);
}

/** The nullable-struct or nullable-scalar type of an assignment LHS, or false. */
function lhs_nullable_struct_type(node: AssignmentNode, status: BuildStatus): boolean {
	if (node.left_value.node_type === "value") {
		const name = (node.left_value as ValueNode).value;
		const t = variable_type(name, status);
		return is_nullable_struct_type(t, status) || is_nullable_scalar_type(t, status);
	}
	if (
		node.left_value.node_type === "access" &&
		(node.left_value as AccessNode).access.node_type === "access_field"
	) {
		const field_type = (node.left_value as AccessNode).access.type;
		return (
			is_nullable_struct_type(field_type, status) || is_nullable_scalar_type(field_type, status)
		);
	}
	return false;
}

/**
 * The C expression for a nullable RHS value's companion `_has` flag, or
 * undefined when the RHS is not itself nullable (a non-null value lifted into
 * a nullable target). A bare variable's flag is `<name>_has`; a field access
 * appends `_has` to its built lvalue.
 */
export function nullable_value_flag_expr(value: BaseNode, status: BuildStatus): string | undefined {
	const t = type_from_value_node(value);
	if (!t?.is_nullable) return undefined;
	if (!is_nullable_struct_type(t, status) && !is_nullable_scalar_type(t, status)) return undefined;
	if (value.node_type === "value") {
		return has_flag_name(c_function_name((value as ValueNode).value));
	}
	const trait_lvalues = trait_field_flag_lvalues(value, status);
	if (trait_lvalues) return trait_lvalues.has;
	if (value.node_type === "access" && (value as AccessNode).access.node_type === "access_field") {
		const saved = begin_code_scratch(status);
		build_node(value, status);
		const expr = end_code_scratch(status, saved);
		return `${expr}_has`;
	}
	return undefined;
}

/**
 * Whether a reassignment's RHS is a FRESH constructor call — one that
 * allocates a brand-new instance and does NOT alias another variable's buffer
 * (`a = List<int>()`, `Box(5)`, `BigInt()`). Such a call discards the old
 * value, so it is safe to eagerly reclaim the old value AND keep the variable
 * in scoped_declarations for a scope-exit free of the fresh value.
 *
 * Returns false for method calls (`a.new(...)`, `k2.new(3)`) and access
 * results, whose by-value return aliases the receiver's backing store — those
 * must NOT be eagerly freed (would be a use-after-free) nor kept for scope-exit
 * free (would double-free the shared buffer).
 */
/** Whether a reassignment's RHS references the named variable (as a self
 * receiver, an access target, or an argument), so eagerly freeing the old LHS
 * value before building the RHS would be a use-after-free. */
function rhs_references_var(node: AssignmentNode, name: string): boolean {
	const names = (n: BaseNode): boolean =>
		(n.node_type === "value" && (n as ValueNode).value === name) || child_nodes(n).some(names);
	return names(node.right_value);
}

function is_fresh_constructor(node: AssignmentNode, status: BuildStatus): boolean {
	const rhs = node.right_value;
	if (rhs.node_type !== "func_call") return false;
	const call = rhs as import("../nodes/FunctionCallNode.ts").default;
	// The called function must be a struct constructor (not a free function).
	const is_ctor = !!structs_named(status.structs, call.name).find((s) => !s.is_simple_type);
	if (!is_ctor) return false;
	// No parameter may reference a variable (access on a var, or a bare var
	// name) — a `ref self`/borrow param means the result aliases that
	// variable's buffer. A plain literal arg (e.g. `Box(5)`) is fine.
	for (const p of call.params ?? []) {
		if (p.node_type === "access") return false;
		if (p.node_type === "value" && status.variable_types?.has((p as ValueNode).value)) return false;
	}
	return true;
}

/**
 * Whether a reassignment's RHS is a method call on the SAME variable
 * (`a = a.new(...)`, `a = a.method()`). Such a call takes `ref self` and
 * reuses/reallocs the variable's existing buffer in place, so the variable
 * must be KEPT in scoped_declarations (scope-exit frees the final buffer) and
 * must NOT be eagerly freed (would be a use-after-free).
 */
function is_self_method_call(node: AssignmentNode, lhs_name: string): boolean {
	const rhs = node.right_value;
	if (rhs.node_type === "access") {
		const target = (rhs as AccessNode).target;
		return target.node_type === "value" && (target as ValueNode).value === lhs_name;
	}
	if (rhs.node_type === "func_call") {
		const call = rhs as import("../nodes/FunctionCallNode.ts").default;
		const first = call.params?.[0];
		if (!first) return false;
		if (first.node_type === "access") {
			const target = (first as AccessNode).target;
			return target.node_type === "value" && (target as ValueNode).value === lhs_name;
		}
		if (first.node_type === "value") {
			return (first as ValueNode).value === lhs_name;
		}
	}
	return false;
}

/**
 * Whether this plain assignment is a bare owned-string variable RHS
 * (`s = t`, no explicit mv, no swap): assignment value semantics apply —
 * the target receives its own copy of the source's bytes. Literals (raw
 * rodata stores), explicitly moved sources (`s = mv t`, owned by the mv
 * transfer path), and view-typed sources (non-mv pair stores) are
 * excluded.
 */
function should_value_copy_string_assign(node: AssignmentNode): boolean {
	const rhs = node.right_value;
	if (node.swap || node.operator || rhs.node_type !== "value") return false;
	const vn = rhs as ValueNode;
	if (typeof vn.value !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(vn.value)) return false;
	if (vn.value === "true" || vn.value === "false" || vn.value === "null") return false;
	if (vn.is_moved) return false;
	const type = vn.type;
	return !!type && type.name === "string" && !type.is_view && !type.is_array;
}

/**
 * Whether the named string variable currently OWNS its heap bytes (and would
 * free them at scope exit). The mv-on-last-use transfer may only suppress
 * the source's free when the source actually owns: a literal-only, borrow-
 * holding, or already-moved source owns nothing, and suppressing its
 * (nonexistent) free would hand the target rodata/container memory that the
 * target's auto_free would then free.
 */
/**
 * Strict predicate for the D3 string-transfer gates: the name provably owns
 * an INDEPENDENT heap buffer. Unlike `string_var_owns_heap` it does not
 * infer from the initializer SHAPE — a destructured binding off a temp
 * (`var [mv k, _] = pairs.at(i)`) has an access initializer but BORROWS the
 * container's / rodata bytes, and handing those to a callee that frees its
 * `mv string` parameter would be an invalid free. Only the explicit
 * heap-string record (dropped on transfer) qualifies.
 */
export function string_transfer_donor_owns_heap(status: BuildStatus, name: string): boolean {
	if (status.moved_string_vars?.has(name)) return false;
	if (status.string_borrow_vars?.has(name)) return false;
	if (status.heap_strings?.has(name)) return true;
	const hit = find_decl_in_c_scopes(status, name);
	const decl = hit?.frame[hit.index];
	if (!decl || decl.type?.name !== "string" || decl.type.is_view || decl.type.is_array)
		return false;
	const value = decl.value;
	if (!value) return false;
	if (is_string_borrow(value)) return false;
	// Shape inference for genuine producers only: a call/method result (the C
	// backend strdup's EVERY string return), a `var` literal init (strdup'd at
	// declare), or a method-call EXPRESSION. An ACCESS initializer may borrow —
	// a plain field read, or a destructured binding off a temp
	// (`var [mv k, _] = pairs.at(i)`) — so only the heap record vouches.
	if (value.node_type === "func_call") return true;
	if (value.node_type === "access") {
		return (value as AccessNode).access?.node_type === "access_func";
	}
	if (value.node_type === "value") {
		const v = value as ValueNode;
		return (
			decl.declaration === "var" &&
			typeof v.value === "string" &&
			v.value.length >= 2 &&
			v.value.startsWith('"') &&
			v.value.endsWith('"')
		);
	}
	return false;
}

export function string_var_owns_heap(status: BuildStatus, name: string): boolean {
	if (status.string_borrow_vars?.has(name)) return false;
	if (status.moved_string_vars?.has(name)) return false;
	if (status.heap_strings?.has(name)) return true;
	const hit = find_decl_in_c_scopes(status, name);
	const decl = hit ? hit.frame[hit.index] : undefined;
	if (!decl) return false;
	const type = decl.type;
	if (!type || type.name !== "string" || type.is_view || type.is_array) return false;
	if (is_string_borrow(decl.value)) return false;
	const value = decl.value;
	if (!value) return false;
	// Mirror free_scoped_declarations' ownership classification for the
	// initializer shapes: a `var` literal or a call/method result was
	// strdup'd or produced fresh heap at the declare. A bare-variable init
	// (`var u = t`) owns only when the declare strdup'd/transferred it, which
	// the declare site records in heap_strings (checked above); reaching the
	// bare-value branch without the mark means u aliases its source's storage
	// (const source, borrow-only literal, or a source outside the declare's
	// scope frame) → refuse. Anything else may still point at static storage.
	if (value.node_type === "value") {
		const v = value as ValueNode;
		if (
			decl.declaration === "var" &&
			typeof v.value === "string" &&
			v.value.length >= 2 &&
			v.value.startsWith('"') &&
			v.value.endsWith('"')
		) {
			return true;
		}
		// A bare-variable initializer (`var u = t`): the declare strdup'd (or
		// transferred) an owned copy into u, and the declare site recorded that
		// in heap_strings — handled by the heap_strings check above. Reaching
		// here without the mark means the declare did NOT dup (a const, a
		// borrow-only literal, or a source outside the declare's scope frame —
		// u aliases its source's storage) → refuse.
		return false;
	}
	return value.node_type === "access" || value.node_type === "func_call";
}

/**
 * The donor of a `= mv xs` heap-array store. A named owned buffer (a local,
 * or a `mv Array<T>` param) is cleared after the store instead of dropping
 * its scope-exit free: the move may sit on one branch only, and the
 * null-guarded free still reclaims the buffer on the paths that kept it.
 * Anything else keeps the static splice. Returns the C name to clear.
 */
export function release_moved_heap_array(rhs: BaseNode, status: BuildStatus): string | undefined {
	if (rhs.node_type !== "value" || !(rhs as ValueNode).is_moved) return undefined;
	const name = (rhs as ValueNode).value;
	const hit = find_decl_in_c_scopes(status, name);
	const decl = hit?.frame[hit.index];
	if (
		decl?.type?.storage_kind === "heap_array" &&
		!decl.type.is_ref &&
		!decl.transferred_to_outer &&
		status.heap_array_vars?.has(name)
	) {
		if (!status.c_moved_heap_arrays) status.c_moved_heap_arrays = new Set();
		status.c_moved_heap_arrays.add(name);
		return c_function_name(name);
	}
	splice_decl_from_c_scopes(status, name);
	return undefined;
}

/**
 * `o = rhs` where `o` is a `ref T[N]` parameter of plain (non-owning) elements:
 * memcpy the N elements into the caller's array. Returns false (emitting
 * nothing) for every other assignment.
 */
function emit_ref_fixed_array_store(node: AssignmentNode, status: BuildStatus): boolean {
	if (node.left_value.node_type !== "value" || node.operator || node.swap) return false;
	const name = c_function_name((node.left_value as ValueNode).value);
	if (!status.function_ref_params?.has(name)) return false;
	const lhs_type = type_from_value_node(node.left_value);
	const length = lhs_type?.length
		? parseInt((lhs_type.length as unknown as ValueNode).value || "0")
		: 0;
	const elem = lhs_type?.name;
	if (
		!lhs_type?.is_array ||
		lhs_type.elem ||
		lhs_type.is_nullable ||
		lhs_type.storage_kind !== "stack_array" ||
		!(length > 0) ||
		!elem ||
		elem === "string" ||
		structs_named(status.structs, elem).some((s) => !s.is_simple_type)
	) {
		return false;
	}
	const elem_c = c_type(elem);
	const bytes = `${length} * sizeof(${elem_c})`;
	const rhs = node.right_value;
	const id = (status.label_counter = (status.label_counter ?? 0) + 1);
	const temp = `_rfa_${id}`;
	if (rhs.node_type === "array") {
		if ((rhs as ArrayValuesNode).values.length !== length) return false;
		status.code += `{ ${elem_c} ${temp}[${length}] = `;
		build_array_values_node(rhs as ArrayValuesNode, status);
		status.code += `; memcpy(${name}, ${temp}, ${bytes}); }\n`;
		return true;
	}
	if (rhs.node_type === "func_call") {
		// The call returns a fresh heap `Array_<T>` buffer: copy, then free it.
		const array_struct = `Array_${mono_type_name(lhs_type)}`;
		status.code += `{ struct ${array_struct} *${temp} = `;
		build_node(rhs, status);
		status.code += `; memcpy(${name}, (char *)${temp} + sizeof(struct ${array_struct}), ${bytes}); free(${temp}); }\n`;
		return true;
	}
	if (rhs.node_type === "value") {
		status.code += `memcpy(${name}, `;
		const heap_elems = heap_array_ref_arg(rhs, type_from_value_node(rhs), status);
		if (heap_elems) {
			status.code += heap_elems;
		} else {
			status.suppress_dereference = true;
			build_node(rhs, status);
			status.suppress_dereference = false;
		}
		status.code += `, ${bytes});\n`;
		return true;
	}
	return false;
}

/**
 * Free the buffer a reassignment of string local `name` displaces. A local
 * with a moved-out flag (c_mv_owns_flags) whose pair was moved away (`a =
 * mv b` sets b's flag) no longer owns that buffer; the store that follows
 * makes it an owner again.
 */
function string_displaced_free(status: BuildStatus, name: string): string {
	const flag = status.c_mv_owns_flags?.get(name);
	const c_name = c_function_name(name);
	if (!flag) return `free(${c_name}.ptr);\n`;
	return `if (!${flag}) { free(${c_name}.ptr); }\n${flag} = 0;\n`;
}

/**
 * Destroy the value a reassignment of local `name` displaces. An owning
 * `mv` struct local carries a moved-out flag (c_mv_owns_flags): a value
 * already moved out (`take(mv x)`, then `x = mk(3)`) is not the local's to
 * destroy, and the store that follows makes the local an owner again.
 */
function emit_displaced_destroys(status: BuildStatus, struct: StructNode, name: string): void {
	const flag = status.c_mv_owns_flags?.get(name);
	if (!flag) {
		emit_struct_destroys(status, struct, c_function_name(name));
		return;
	}
	status.code += `if (!${flag}) {\n`;
	emit_struct_destroys(status, struct, c_function_name(name));
	status.code += `}\n${flag} = 0;\n`;
}

/**
 * Emit the handle a trait-typed field takes ownership of: `NULL`, a value
 * conformer boxed onto the heap, or an existing handle (a trait local moved
 * in is spliced out of its scope, so it isn't freed twice).
 */
function emit_trait_handle_rhs_c(
	rhs: BaseNode,
	trait_name: string,
	nir_rhs: NirExpr | null | undefined,
	status: BuildStatus,
): void {
	if (rhs.node_type === "value" && (rhs as ValueNode).value === "null") {
		status.code += `NULL`;
		return;
	}
	if (try_emit_boxed_trait_arg_c(status, rhs, trait_name)) return;
	status.code += `(void *)`;
	status.suppress_dereference = true;
	emit_rhs_value(rhs, nir_rhs, status);
	status.suppress_dereference = false;
	if (rhs.node_type === "value") {
		splice_decl_from_c_scopes(status, (rhs as ValueNode).value);
	}
}

/**
 * The hop of a field-store chain that reads a trait-declared field
 * (`l.pos` in `l.pos.x = …`, `l` trait-typed) below the stored field
 * itself, with the access whose target it is.
 */
function inner_trait_field_hop(
	left: BaseNode,
	status: BuildStatus,
): { hop: AccessNode; parent: AccessNode } | undefined {
	if (left.node_type !== "access") return undefined;
	let parent = left as AccessNode;
	while (parent.target.node_type === "access") {
		const hop = parent.target as AccessNode;
		if (hop.access.node_type !== "access_field") return undefined;
		const hop_type = (hop.access as AccessFieldNode).type;
		const owner_type = type_from_value_node(hop.target);
		if (
			hop_type?.name &&
			!hop_type.is_array &&
			!is_trait_field_type(hop_type, status) &&
			status.traits.some((t) => t.name === owner_type?.name)
		) {
			return { hop, parent };
		}
		parent = hop;
	}
	return undefined;
}

/** `at = if …` through a reference: the branch fills a temp, which is then stored. */
function build_branch_into_ref(node: AssignmentNode, status: BuildStatus): boolean {
	if (node.operator || node.swap || node.left_value.node_type !== "value") return false;
	if (!is_branch_expression(node.right_value)) return false;
	const name = (node.left_value as ValueNode).value;
	const type = referenced_type(name, type_from_value_node(node.left_value), status);
	const join = branching_join(type, status);
	if (!type || !join) return false;
	const temp = `_through_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
	const struct = structs_named(status.structs, join.mono_name).find((s) => !s.is_simple_type);
	const c_spell = struct
		? `struct ${join.mono_name}${struct.is_class ? "*" : ""}`
		: c_type(join.mono_name);
	status.code += `${c_spell} ${temp};\n`;
	const old_return_assign = status.return_assign;
	const old_join_owned = status.join_needs_owned_string;
	status.return_assign = temp;
	if (join.kind === "string") status.join_needs_owned_string = true;
	build_node(node.right_value, status);
	status.join_needs_owned_string = old_join_owned;
	status.return_assign = old_return_assign;
	const value = new ValueNode(node.right_value.start, temp, type);
	// (A string is copied by the store, so the temp's own is freed after it.)
	value.is_moved = !!struct || join.kind === "struct";
	build_assignment_node(new AssignmentNode(node.start, node.left_value, value), status);
	if (join.kind === "string") status.code += `free(${temp}.ptr);\n`;
	return true;
}
