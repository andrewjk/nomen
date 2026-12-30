import add_error from "../../add_error.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import { SCALAR_TYPES } from "../../built_in_types.ts";
import type FunctionCallNode from "../../nodes/FunctionCallNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import type Type from "../../nodes/Type.ts";
import type CheckStatus from "../CheckStatus.ts";
import is_sendable_type from "./is_sendable_type.ts";
import {
	enforce_spawn_arg_region,
	is_owning_spawn_arg,
	spawn_arg_root_name,
} from "./spawn_region.ts";
import type_from_value_node from "./type_from_value_node.ts";
import type_name from "./type_name.ts";
import { struct_has_view_fields } from "./view_fields.ts";

function is_struct_name(name: string | undefined, status: CheckStatus): boolean {
	return structs_named(status.structs, name).some((s) => !s.is_simple_type);
}

/** Whether a non-struct value can be lent to a task by `ref`: a number, a
 *  bool, a plain enum or bitset, or an array of values. A string's (or a
 *  payload enum's) old value is freed by the caller after an ordinary call,
 *  which a task's caller has left behind; a nullable or view has no slot. */
function can_lend_by_ref(type: Type, status: CheckStatus): boolean {
	if (!type.name || type.is_nullable || type.is_view || type.elem || type.is_nullable_array) {
		return false;
	}
	if (type.is_array) return true;
	const enumeration = status.enums.find((e) => e.name === type.name);
	if (enumeration) return !enumeration.cases.some((c) => c.params.length);
	return SCALAR_TYPES.includes(type.name) || status.bitsets.some((b) => b.name === type.name);
}

/**
 * Validate a spawn's packed arguments (CLOSURE.md Phase 3d; the shrunk
 * `Sendable` — docs/ASYNC.md, "Design decisions"; STRUCT_PLAN_3 N1a R1 for
 * the region classification).
 *
 * Argument classes at the task boundary:
 *
 * - MOVED (`mv T` param): the callee takes exclusive ownership — no
 *   sharing, no race, no region to prove.
 * - OWNING VALUE STRUCT, bare, INSIDE an `async` block: a region-checked
 *   BORROW (R1) — the env takes a pointer (no deep copy), the donor must
 *   join-bound (the root rule), and the freeze makes it const until the
 *   block exits (R3). Stamped `region_borrowed_args` for the backends'
 *   packers. OUTSIDE a nursery there is no join to bound a borrow, so the
 *   pack keeps today's env deep-copy.
 * - `view`-typed: a borrow of its source — region-checked + frozen inside a
 *   nursery (the env's (ptr, len) pair aliases the source either way).
 * - Class/trait references: shared pointers — `Sendable` gates aliasability
 *   (the shipped transition-era rule), and the root rule bounds the alias
 *   inside a nursery.
 * - Scalars/strings and Copyable structs: copied at the boundary (strings
 *   deep-copied at pack) — no checks.
 */
export default function validate_spawn_args_sendable(
	call: FunctionCallNode,
	status: CheckStatus,
	reason?: string,
): void {
	const callee_params = (call.resolved_function as FunctionNode | undefined)?.params?.filter(
		(p) => !p.is_self_param,
	);
	// The label the freeze carries: when a later write to a borrowed donor
	// conflicts, the error names THIS spawn ("the 'worker' spawn") — the
	// lend rides the unspelled read-only default flavor, so the write gate
	// is where the disclosure happens.
	const callee_name = (call.resolved_function as FunctionNode | undefined)?.name;
	const task_label = callee_name ? `the '${callee_name}' spawn` : "a spawn";
	for (let i = 0; i < call.params.length; i++) {
		const param = call.params[i];
		let arg_type: Type = type_from_value_node(param, status);
		// A constant-folded argument (e.g. `"a" + "b"` → a synthetic data
		// label value) resolves to no declared name — fall back to the
		// checker-stamped node type, which the fold sets.
		const stamped = (param as unknown as { type?: Type }).type;
		if (!arg_type.name && stamped?.name) {
			arg_type = stamped;
		}
		// MOVED: the callee's `mv T` parameter takes exclusive ownership
		// of the argument — no sharing, no race, no region to prove.
		if (callee_params?.[i]?.is_moved) {
			continue;
		}
		// (What its views point into isn't followed into a task.)
		if (!arg_type.is_view && struct_has_view_fields(arg_type.name, status)) {
			add_error(
				status,
				"cannot_pass_view_struct",
				`cannot pass a '${arg_type.name}' to a task — it has 'view' fields; pass the fields (the views) instead`,
				param.start,
			);
			continue;
		}
		const inside_nursery = (status.nursery_depth ?? 0) > 0;
		// R1: a `ref T` parameter (T a VALUE struct) inside a nursery is a
		// mutable borrow — the env passes the donor's address (no copy), the
		// root rule bounds the donor, and the freeze keeps the donor itself
		// const while the callee mutates through the ref. Outside a nursery
		// the pack keeps the env copy (no join to bound the borrow).
		const callee_param = callee_params?.[i];
		// The scalar and array forms pass an address too, so they take the
		// same rules — and have nothing to fall back on without a join.
		const by_address = arg_type.is_array || !is_struct_name(arg_type.name, status);
		if (callee_param?.type?.is_ref && arg_type.name && by_address) {
			const donor = spawn_arg_root_name(param);
			const global_donor =
				donor !== undefined && !!status.values.findLast((v) => v.name === donor)?.is_global;
			if (!can_lend_by_ref(arg_type, status)) {
				add_error(
					status,
					"spawn_argument_ref_unsupported",
					`a task can't take a \`ref ${type_name(arg_type)}\` — return the new value from the task instead, or share it through a Locked<T> or Channel`,
					param.start,
				);
			} else if (!inside_nursery && !global_donor) {
				add_error(
					status,
					"spawn_argument_ref_unbounded",
					`a task can only take '${donor ?? "a value"}' by \`ref\` inside an 'async' block — outside one, nothing keeps it alive until the task ends`,
					param.start,
				);
			} else {
				if (!call.region_borrowed_args) call.region_borrowed_args = [];
				if (!call.region_borrowed_args.includes(i)) call.region_borrowed_args.push(i);
				enforce_spawn_arg_region(call, param, arg_type, status, true, task_label);
			}
			continue;
		}
		if (
			inside_nursery &&
			callee_param?.type?.is_ref &&
			arg_type.name &&
			!arg_type.is_view &&
			!arg_type.is_array
		) {
			const st = structs_named(status.structs, arg_type.name).find(
				(st_) => !st_.is_class && !st_.is_simple_type,
			);
			if (st) {
				if (!call.region_borrowed_args) call.region_borrowed_args = [];
				if (!call.region_borrowed_args.includes(i)) call.region_borrowed_args.push(i);
				enforce_spawn_arg_region(call, param, arg_type, status, true, task_label);
				continue;
			}
		}
		// R1: an OWNING value struct passed bare inside a nursery is a
		// region-checked borrow. `Sendable` does not apply to it — the env
		// aliases the donor's storage and the root rule + freeze bound it.
		if (is_owning_spawn_arg(arg_type, status)) {
			// A PROCESS-LIFETIME GLOBAL donor is its own region proof — the
			// same exemption the detach rule takes (enforce_detach_owns_
			// captures): nothing can dangle because nothing ever ends. The
			// app-lifetime Channel/Mutex share (the daemon handshake, a
			// worker pool's lock) rides this — the env packs the pointer
			// (a borrow, no copy, no destroy) and the global stays live.
			const bare_root = spawn_arg_root_name(param);
			const bare_decl =
				bare_root !== undefined ? status.values.findLast((v) => v.name === bare_root) : undefined;
			const global_donor = !!bare_decl?.is_global;
			if (!inside_nursery && !global_donor) {
				// Outside a nursery there is no join to bound a borrow, and an
				// env deep-copy is unsound for mv structs (the pack copies
				// string fields only — a container field would share its
				// buffer and double-free at teardown). The borrow needs the
				// nursery's region proof. The donor's name (when the argument
				// is a bare variable) names the fix.
				const donor = spawn_arg_root_name(param);
				add_error(
					status,
					"spawn_argument_owns_heap",
					`spawn argument of type ${arg_type.name} owns heap memory — spawn it inside an 'async' block as a borrowed read (the join bounds the borrow)${
						donor ? `, or mv it in ('mv ${donor}')` : ""
					}`,
					param.start,
				);
				continue;
			}
			if (!call.region_borrowed_args) call.region_borrowed_args = [];
			if (!call.region_borrowed_args.includes(i)) call.region_borrowed_args.push(i);
			if (inside_nursery)
				enforce_spawn_arg_region(call, param, arg_type, status, false, task_label);
			continue;
		}
		// R1: a `view`-typed argument is a borrow of its source — region-
		// checked + frozen inside a nursery (outside one, the env's pair
		// copy has no join to bound it; the shipped posture applies).
		if (inside_nursery && arg_type.is_view && !arg_type.is_array) {
			enforce_spawn_arg_region(call, param, arg_type, status, false, task_label);
			continue;
		}
		if (is_sendable_type(arg_type.name, status)) {
			// The Sendable gate waves SHARED class/trait references through —
			// inside an `async { }` block their donor must still join-bound
			// (STRUCT_PLAN_3 N1a R2 / N1b E3, in spawn_region.ts).
			enforce_spawn_arg_region(call, param, arg_type, status, false, task_label);
			continue;
		}
		add_error(
			status,
			"spawn_argument_not_sendable",
			`Spawn argument of type ${arg_type.name || "<unknown>"} is not Sendable${
				reason ??
				" — a shared class/trait reference crossing a task boundary must be marked Sendable; mv it in (a `mv` parameter), share it as a checked region borrow inside an 'async' block, or mediate it through Mutex/Channel/Atomic<T>"
			}`,
			param.start,
		);
	}
}
