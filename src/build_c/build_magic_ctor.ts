import { task_label_c } from "../build_common/cancel_watch_runtime.ts";
import { has_destroy, struct_needs_auto_destroy } from "../build_common/destroy_analysis.ts";
import emission_label from "../build_common/emission_label.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { is_wrapped_array_result, result_slot_free_c } from "../build_common/result_slot_free.ts";
import { spawn_env_destroys_moved_arg } from "../build_common/spawn_moved_arg.ts";
import { param_is_string_transfer } from "../build_common/string_transfer.ts";
import { structs_named } from "../build_common/structs_named.ts";
import { is_built_in_type } from "../built_in_types.ts";
import FunctionCallNode from "../nodes/FunctionCallNode.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import type StructNode from "../nodes/StructNode.ts";
import type Type from "../nodes/Type.ts";
import ValueNode from "../nodes/ValueNode.ts";
import { string_transfer_donor_owns_heap } from "./build_assignment_node.ts";
import build_node from "./build_node.ts";
import { ensure_weak_runtime } from "./build_spawn_node.ts";
import {
	ensure_concurrency_runtime,
	spawn_arg_c_types,
	spawn_arg_types,
} from "./build_spawn_node.ts";
import type BuildStatus from "./BuildStatus.ts";
import c_function_name from "./utils/c_function_name.ts";
import { splice_decl_from_c_scopes } from "./utils/c_scope.ts";
import c_type from "./utils/c_type.ts";
import { materialize_func_value } from "./utils/closure.ts";
import { emit_closure_env_type } from "./utils/closure_env.ts";
import { c_view_string_arg } from "./utils/view_value.ts";

/**
 * The `Spawnable` construction (the deferred-call special form — the library
 * `Thread(fn(args))` / `Coroutine(fn(args))`, or any other `Spawnable`
 * conformer; docs/ASYNC.md, "The construction special form") — packs
 * the wrapped call's
 * arguments EAGERLY into a task environment, allocates the result slot,
 * cancel flag, and future, and builds the task closure — a heap descriptor
 * over that environment (the same ABI every lambda lowers to; the runtime's
 * submit/fiber/detach seams all speak it since Phase 3a). The expression
 * yields a heap instance carrying the handles — a real, storable value
 * whose launch (`.start()` / `.detach()` / a nursery's
 * `.start(...)` for the library flavors; the class's own launch methods for
 * a user primitive) submits the packed closure and transfers the handles
 * out of the instance.
 */

/** The instance class the construction stamps: the reserved library flavors
 *  by flag, else the node's type name (the Awaitable class the checker
 *  resolved). Shared by both backends. */
export function spawn_ctor_class_name(node: FunctionCallNode): string {
	if (node.is_fiber_ctor) return "Coroutine";
	if (node.is_thread_ctor) return "Thread";
	return node.type?.name || "Thread";
}

/** Mono instance name + instance-field facts for one construction site:
 *  `mono_name` flattens the class's T (a non-generic Awaitable class is
 *  constructed bare), `has_started` gates the optional must-start flag
 *  write, `traits` gates the vtable install (a user Awaitable instance is
 *  trait-dispatchable — its `_vt` must point at the class's traits table;
 *  Thread/Coroutine keep their exact historical emission, vtable-less), and
 *  `is_class` picks the instance representation: classes yield a heap
 *  pointer, value-struct spawnables (STRUCT_PLAN_3 Phase R — the
 *  construction hook survives on mv structs) yield the inline value.
 *  Only a class carries an embedded `_vt`, so `traits` implies `is_class`. */
export function spawn_instance_info(
	node: FunctionCallNode,
	status: BuildStatus,
): { mono_name: string; has_started: boolean; traits: boolean; is_class: boolean } {
	const class_name = spawn_ctor_class_name(node);
	const struct: StructNode | undefined = structs_named(status.structs, class_name).at(0);
	const generic = !!struct && struct.type_params.length > 0;
	const is_class = !!struct?.is_class;
	return {
		mono_name: generic ? mono_type_name(class_name, node.type?.type_args) : class_name,
		has_started: !!struct?.fields.some((f) => f.name === "started"),
		// A value-struct spawnable (`Thread`, `Coroutine`) conforms to
		// traits too (`Spawnable<T>`): install its table (declared at the
		// install: a mono built late emits its table after this ctor), or a dispatch
		// through the trait reads the constructed-stamp `1` as a vtable.
		traits: (is_class ? !!node.is_awaitable_ctor : true) && !!struct?.traits.length,
		is_class,
	};
}

/** The trampoline/descriptor C types for one spawn site. */
export interface SpawnTaskC {
	returns_value: boolean;
	c_ret_type: string;
	slot_c_type: string;
}

/** Resolve the trampoline's return/result-slot C types from the wrapped
 *  call's return type (the same rules every spawn emitter used pre-3b). */
export function spawn_task_c_types(
	function_return_type: Type | undefined,
	status: BuildStatus,
	companion = false,
): SpawnTaskC {
	const return_type_name = function_return_type?.name;
	const returns_value = !!(
		return_type_name &&
		return_type_name !== "void" &&
		return_type_name !== "?"
	);
	const is_class_ret =
		returns_value && !!structs_named(status.structs, return_type_name).find((s) => s.is_class);
	const is_trait_ret = returns_value && !!status.traits.find((t) => t.name === return_type_name);
	// A value-struct result is named by its struct TAG — the typedef may be
	// `nm_`-mangled (the aarch64 companion, a GUI C build) — and by its MONO
	// name, so a generic result (`Cell<int>`) is `struct Cell_int`.
	const struct_ret_name =
		returns_value && !is_class_ret && !is_trait_ret
			? mono_type_name(function_return_type!)
			: undefined;
	const is_struct_ret =
		!!struct_ret_name &&
		!!structs_named(status.structs, struct_ret_name).find(
			(s) => !s.is_simple_type && !s.is_generic,
		);
	// An enum result (a `T ! E` result is the `Result` enum) is named the same
	// way: a payload enum by its struct TAG. In the aarch64 companion, where
	// enum typedef names are mangled, a payload-less enum is the `int` its C
	// enum lowers to; the C backend keeps its typedef name.
	const enum_ret =
		struct_ret_name && !is_struct_ret
			? status.enums.find((e) => e.name === struct_ret_name && !e.is_generic)
			: undefined;
	const c_ret_type = !returns_value
		? "void"
		: is_class_ret || is_trait_ret
			? `struct ${return_type_name} *`
			: is_struct_ret || enum_ret?.has_associated_data
				? `struct ${struct_ret_name}`
				: enum_ret && companion
					? "int"
					: c_type(return_type_name!);
	// The result slot carries the full return VALUE — a fat `string` result is
	// a 16-byte nomen_string, so the cell is typed (and sized) as the return
	// type, not a fixed unsigned long long (which truncated the len half).
	const slot_c_type = returns_value ? c_ret_type : "unsigned long long";
	return { returns_value, c_ret_type, slot_c_type };
}

/**
 * Emit (headers, file scope) the per-site task body for a wrapped call:
 * the env struct (packed args + result slot + cancel flag + future), the
 * closure-body trampoline (`void (*)(struct nomen_closure *)` — the code
 * receives the closure itself and reaches the env through it), and the
 * site's static descriptor template. Shared by Thread and Coroutine
 * constructions.
 */
export function emit_spawn_task_body(
	call: FunctionCallNode,
	status: BuildStatus,
	id: number,
	task_c: SpawnTaskC,
): {
	struct_name: string;
	desc_name: string;
	arg_c_types: string[];
	func_name: string;
	owned_args: OwnedArg[];
} {
	const func_name = c_function_name(emission_label(call.resolved_function ?? call));
	const struct_name = `__nomen_spawn_${id}_args`;
	const tramp_name = `__nomen_spawn_${id}_trampoline`;
	const desc_name = `__nomen_spawn_${id}_descriptor`;
	const destroy_name = `__nomen_spawn_${id}_env_destroy`;
	const arg_c_types = spawn_arg_c_types(call, status);
	const arg_types = spawn_arg_types(call, status);
	const { returns_value, c_ret_type, slot_c_type } = task_c;

	// Ownership classification (Phase 3d; STRUCT_PLAN_3 N1a R1): the env is
	// an OWNING struct. A fat `string` arg is duplicated at pack time (a raw
	// pair copy would alias and dangle the moment the caller's scope exit
	// ran) and freed by the env destructor. A mv value-struct arg is
	// COPIED (malloc + string-field strdups, `<T>_destroy` + free at
	// teardown) — EXCEPT when the checker stamped it a region-checked
	// BORROW (`region_borrowed_args`: a mv struct passed bare inside an
	// `async { }` block): the env then holds the donor's pointer itself, the
	// destructor leaves it alone, and the R3 freeze keeps the donor const
	// until the join. Class and trait args stay shared pointers (the
	// Sendable contract).
	const region_borrowed = new Set(call.region_borrowed_args ?? []);
	// The env's struct storage is typed by the MONO name (`List_int`, not the
	// generic template `List` — the template is never emitted as a C struct,
	// so `struct List` is an incomplete type and the trampoline's forward
	// declaration of the wrapped function would conflict with its real
	// mono signature). Mirrors the aarch64 packer.
	const arg_mono_struct = (t: Type | undefined): ReturnType<typeof status.structs.at> => {
		if (!t?.name) return undefined;
		const mono = mono_type_name(t);
		return structs_named(status.structs, mono).find((s) => !s.is_simple_type);
	};
	const arg_c_types_with_owned = arg_c_types.map((ct, i) => {
		const st = arg_mono_struct(arg_types[i]);
		const t = arg_types[i];
		if (t.is_view) return ct;
		// A `T[N]` is its first element's address, and a `ref` scalar its own.
		if (t.storage_kind === "stack_array") {
			return st ? `struct ${st.name} *` : `${c_type(t.name)} *`;
		}
		if (t.is_array) return ct;
		if (region_borrowed.has(i) && !st) return `${ct} *`;
		return st && !st.is_class && !is_built_in_type(st.name) ? `struct ${st.name} *` : ct;
	});
	const owned_args: OwnedArg[] = arg_types.map((t, i) => {
		if (t.is_view && !t.is_array) return { index: i, kind: "view" as const };
		if (region_borrowed.has(i)) {
			if (t.is_array && !t.is_view) return { index: i, kind: "array" as const };
			const st = arg_mono_struct(t);
			return { index: i, kind: "borrowed" as const, struct_name: st?.name };
		}
		if (t.name === "string" && !t.is_view && !t.is_array) {
			// D3 transfer: a `mv string` argument to the wrapped call hands
			// the buffer to the CALLEE — the env packs the pair raw and owns
			// nothing (the callee's param teardown frees it). A plain string
			// arg stays caller-owned: the env deep-copies and the env
			// destructor frees the copy.
			const cp = call.resolved_function?.params?.filter((p) => !p.is_self_param)[i];
			const callee_mv_string = param_is_string_transfer(call.resolved_function, cp);
			return {
				index: i,
				kind: (callee_mv_string ? "string-transfer" : "string") as "string" | "string-transfer",
			};
		}
		if (!t.is_view && !t.is_array && t.name) {
			const st = arg_mono_struct(t);
			if (st && !st.is_class) {
				// The callee ABI passes value structs by POINTER, and an
				// inline struct field would be incomplete at the env's
				// definition point — the same shape the capture machinery
				// chose (Phase 2c): the env holds a malloc'd COPY; when the
				// struct owns anything the destructor destroys + frees it.
				// Top-level string fields are deep-copied at pack (a raw
				// byte copy would alias the donor's buffers — rodata for a
				// literal field — and <T>_destroy would free them
				// invalidly).
				// A `mv x` argument: the env destroys it only when the
				// callee's moved-param teardown won't (see
				// spawn_env_destroys_moved_arg); otherwise it frees just
				// the storage shell.
				const moved = !!call.move_param_indices?.includes(i);
				const owns =
					(has_destroy(st) || struct_needs_auto_destroy(st, status)) &&
					(!moved || spawn_env_destroys_moved_arg(call, i, st.name, status.structs, status.traits));
				const string_fields = st.fields
					.filter(
						(f) =>
							f.type.name === "string" && !f.type.is_view && !f.type.is_array && !f.type.is_ref,
					)
					.map((f) => f.name);
				return {
					index: i,
					kind: "struct" as const,
					struct_name: st.name,
					owns,
					string_fields,
				};
			}
		}
		return { index: i, kind: "plain" as const };
	});

	// Forward-declare the wrapped function before the trampoline. The
	// trampoline is a full function definition appended to the headers, and
	// it may be appended BEFORE the function's own prototype lands there —
	// struct methods are built before free functions, so a spawn inside a
	// method (e.g. a monomorphized generic body) emits its trampoline ahead
	// of any free function declared after the generic struct. A compatible
	// redeclaration is legal C, so emitting this unconditionally is safe.
	// A release build declares user functions `NOMEN_LOCAL` (internal
	// linkage); the redeclaration must agree.
	const local = status.local_functions && call.resolved_function?.is_library !== true;
	let header = `${local ? "NOMEN_LOCAL " : ""}${c_ret_type} ${func_name}(${arg_c_types_with_owned.join(", ")});\n`;

	header += `struct ${struct_name} {\n`;
	for (let i = 0; i < arg_c_types_with_owned.length; i++) {
		header += `\t${arg_c_types_with_owned[i]} arg${i};\n`;
	}
	header += `\t${slot_c_type} *result_slot;\n`;
	header += `\tunsigned long long *cancel_flag;\n`;
	header += `\tstruct nomen_future *future;\n`;
	header += `};\n`;

	// The env destructor (Phase 3d): frees each duplicated string and runs
	// `<T>_destroy` on the env's mv-struct copies. Region-BORROWED args
	// (N1a R1) are skipped — the env aliases the donor's storage and owns
	// nothing. Wired through the descriptor's destroy_env slot, so every
	// release path (future release, daemon teardown) reclaims the env's
	// owned state uniformly.
	const env_owns = owned_args.some(
		(o) => !["plain", "borrowed", "array", "view", "string-transfer"].includes(o.kind),
	);
	if (env_owns) {
		// The arg structs' destructors may not be declared yet (a spawn
		// inside one generic's method over another generic's mono):
		// declare each before use; a repeated prototype is harmless.
		for (const o of owned_args) {
			if (o.kind === "struct" && o.owns) {
				header += `void ${o.struct_name}_destroy(struct ${o.struct_name} *self);\n`;
			}
		}
		header += `static void ${destroy_name}(void *_p) {\n`;
		header += `\tstruct ${struct_name} *a = (struct ${struct_name} *)_p;\n`;
		for (const o of owned_args) {
			if (o.kind === "string") {
				header += `\tfree(a->arg${o.index}.ptr);\n`;
			} else if (o.kind === "struct") {
				if (o.owns) header += `\t${o.struct_name}_destroy(a->arg${o.index});\n`;
				header += `\tfree(a->arg${o.index});\n`;
			}
		}
		header += `}\n`;
	}
	// Trampoline: signature is the closure ABI — the code receives the
	// closure itself, and the args struct rides in `env`. The pool worker
	// (or fiber scheduler) calls it; the trampoline calls the user function
	// and signals the future when done. The closure itself is disposed by
	// the future's last release (owner_args), not here.
	header += `static void ${tramp_name}(struct nomen_closure *_c) {\n`;
	header += `\tstruct ${struct_name} *a = (struct ${struct_name} *)_c->env;\n`;
	header += `\t__nomen_set_cancel_flag(a->cancel_flag);\n`;
	if (returns_value) {
		header += `\t${c_ret_type} _r = ${func_name}(`;
	} else {
		header += `\t${func_name}(`;
	}
	for (let i = 0; i < arg_c_types_with_owned.length; i++) {
		if (i > 0) header += ", ";
		header += `a->arg${i}`;
	}
	header += ");\n";
	if (returns_value) {
		header += `\t*(a->result_slot) = _r;\n`;
	}
	header += `\t__nomen_set_cancel_flag(NULL);\n`;
	header += `\t__nomen_future_complete(a->future);\n`;
	// The trampoline holds one future reference for the duration of the run —
	// release it only after signaling, so the future (and the result slot it
	// owns) is guaranteed alive while the result is written. The final
	// release disposes the task closure (env + descriptor).
	header += `\t__nomen_future_release(a->future);\n`;
	header += `}\n`;
	// Static descriptor template for this site: every construction copies it
	// into a heap descriptor (owned = 1) carrying the per-construction env —
	// and the env destructor when the env owns anything.
	const has_env_destroy = env_owns;
	header += `static struct nomen_closure ${desc_name} = { (void *)${tramp_name}, NULL, 0, ${
		has_env_destroy ? `(void (*)(void *))${destroy_name}` : "NULL"
	} };\n`;
	status.headers += header;

	return { struct_name, desc_name, arg_c_types, func_name, owned_args };
}

/** One spawn argument's env-ownership classification (Phase 3d). */
export interface OwnedArg {
	index: number;
	kind: "string" | "string-transfer" | "struct" | "borrowed" | "array" | "view" | "plain";
	struct_name?: string;
	owns?: boolean;
	string_fields?: string[];
}

/**
 * `WeakHandle<T>(obj)` (STRUCT_PLAN_3 N3), C backend: register the tracked
 * object and yield the 16-byte handle VALUE (a GCC statement expression —
 * two u64 fields return by value inside any initializer).
 */
function build_weak_ctor(node: FunctionCallNode, status: BuildStatus) {
	ensure_weak_runtime(status);
	const obj = node.params[0];
	const mono = mono_type_name(node.type);
	status.code += `({ unsigned long long _wid = __nomen_weak_register((void *)`;
	build_node(obj, status);
	status.code += `); (struct ${mono}){ .id = _wid, .gen = __nomen_weak_gen(_wid) }; })\n`;
}

/**
 * Build a spawn-sugar construction expression (`Thread(fn(args))` /
 * `Coroutine(fn(args))`, or a user Awaitable class's `MyThing(fn(args))`):
 * a GCC statement expression that packs the args, allocates the machinery,
 * constructs the task closure, and yields the heap instance.
 */
export default function build_magic_ctor_node(node: FunctionCallNode, status: BuildStatus) {
	// `WeakHandle<T>(obj)` (STRUCT_PLAN_3 N3): register the object and yield
	// the 16-byte handle VALUE — a statement expression, not a heap
	// instance.
	if (node.is_weak_ctor) {
		build_weak_ctor(node, status);
		return;
	}
	const kind = spawn_ctor_class_name(node);
	const info = spawn_instance_info(node, status);
	const call = node.params[0] as FunctionCallNode;
	const id = status.spawn_counter ?? 0;
	status.spawn_counter = id + 1;

	// Emit pool infrastructure on first spawn (file scope, deduped).
	ensure_concurrency_runtime(status);

	if (node.is_func_value_ctor) {
		build_fn_value_ctor(node, status, id, kind, info);
		return;
	}

	const task_c = spawn_task_c_types(node.function_return_type, status);
	const { struct_name, desc_name, owned_args } = emit_spawn_task_body(call, status, id, task_c);
	const { returns_value, slot_c_type } = task_c;
	const mono_name = info.mono_name;

	// Statement expression: pack args, allocate slot/flag/future, build the
	// task closure, construct the instance.
	status.code += `({\n`;
	status.code += `\tstruct ${struct_name} *_args = (struct ${struct_name} *)malloc(sizeof(struct ${struct_name}));\n`;
	for (let i = 0; i < call.params.length; i++) {
		const owned = owned_args.find((o) => o.index === i);
		if (owned?.kind === "string") {
			// The env owns a deep copy; the caller's own buffer is untouched.
			status.code += `\t_args->arg${i} = nomen_str_dup(`;
			build_node(call.params[i], status);
			status.code += ");\n";
		} else if (owned?.kind === "view") {
			status.code += `\t_args->arg${i} = `;
			c_view_string_arg(call.params[i], status);
			status.code += ";\n";
		} else if (owned?.kind === "string-transfer") {
			// D3 transfer: the env owns nothing — pack the pair raw and drop
			// the donor's scope-exit free (the wrapped callee's param
			// teardown frees the buffer at its exit). A donor the ownership
			// predicate cannot vouch for is materialized into an owned copy.
			const donor =
				call.params[i].node_type === "value" ? (call.params[i] as ValueNode).value : undefined;
			const donor_owns =
				donor !== undefined &&
				typeof donor === "string" &&
				string_transfer_donor_owns_heap(status, donor);
			status.code += `\t_args->arg${i} = `;
			if (!donor_owns) status.code += `nomen_str_dup(`;
			build_node(call.params[i], status);
			if (!donor_owns) status.code += `)`;
			status.code += ";\n";
			if (donor_owns && donor !== undefined) {
				const src_flag = status.c_mv_owns_flags?.get(donor);
				if (src_flag !== undefined) {
					status.code += `\t${src_flag} = 1;\n`;
				} else {
					if (!status.moved_string_vars) status.moved_string_vars = new Set();
					status.moved_string_vars.add(donor);
				}
			}
		} else if (owned?.kind === "struct") {
			// The env owns a malloc'd copy of the struct's bytes with its
			// top-level string fields deep-copied; the env destructor
			// destroys + frees it. A struct PARAMETER donor is itself a
			// pointer, so dereference it.
			//
			// A `mv x` argument MOVES instead: the env takes the donor's bytes
			// as-is (no string-field dups — the buffers transfer with it) and
			// the donor's scope-exit destroy is dropped, so a moved socket or
			// file handle is closed exactly once, by the env destructor.
			const st = owned.struct_name;
			const moved_donor =
				call.move_param_indices?.includes(i) && call.params[i].node_type === "value"
					? String((call.params[i] as ValueNode).value)
					: undefined;
			status.code += `\t_args->arg${i} = ({ struct ${st} *_v = (struct ${st} *)malloc(sizeof(struct ${st})); *_v = `;
			build_node(call.params[i], status);
			status.code += `;`;
			if (moved_donor === undefined) {
				for (const f of owned.string_fields ?? []) {
					status.code += ` { nomen_string _t = nomen_str_dup(_v->${f}); _v->${f} = _t; }`;
				}
			}
			status.code += ` _v; });\n`;
			if (moved_donor !== undefined) {
				const src_flag = status.c_mv_owns_flags?.get(moved_donor);
				if (src_flag !== undefined) {
					status.code += `\t${src_flag} = 1;\n`;
				} else {
					splice_decl_from_c_scopes(status, moved_donor);
				}
			}
		} else if (owned?.kind === "borrowed") {
			// N1a R1: a region-checked borrow — the env stores the donor's
			// own address (no copy, no env-side destroy). `build_node` yields
			// the donor's VALUE expression (locals by name, pointer params
			// dereferenced), so the address is `&(...)`: `&xs` for a local,
			// `&(*items)` (= items) for a param — valid C per the value
			// emitter's contract. The R3 freeze keeps the donor const until
			// the join.
			status.code += `\t_args->arg${i} = &(`;
			build_node(call.params[i], status);
			status.code += ");\n";
		} else {
			// An array is already an address; a `ref` parameter passed on is too.
			status.suppress_dereference = owned?.kind === "array" && call.params[i].node_type === "value";
			status.code += `\t_args->arg${i} = `;
			build_node(call.params[i], status);
			status.code += ";\n";
			status.suppress_dereference = false;
		}
	}
	if (returns_value) {
		status.code += `\t${slot_c_type} *_result_ptr = (${slot_c_type} *)malloc(sizeof(${slot_c_type}));\n`;
		status.code += `\tmemset(_result_ptr, 0, sizeof(${slot_c_type}));\n`;
	} else {
		// A void task's slot still exists (16 bytes — Task.result may read
		// the pair) but is never written.
		status.code += `\tunsigned long long *_result_ptr = (unsigned long long *)malloc(16);\n`;
		status.code += `\tmemset(_result_ptr, 0, 16);\n`;
	}
	status.code += `\t_args->result_slot = _result_ptr;\n`;
	status.code += `\tunsigned long long *_cancel_ptr = __nomen_cancel_cell_new();\n`;
	status.code += `\t_args->cancel_flag = _cancel_ptr;\n`;
	status.code += `\tstruct nomen_future *_future = (struct nomen_future *)calloc(1, sizeof(struct nomen_future));\n`;
	status.code += `\tpthread_mutex_init(&_future->mu, NULL);\n`;
	status.code += `\tpthread_cond_init(&_future->cv, NULL);\n`;
	status.code += `\t_future->done = 0;\n`;
	status.code += `\t_future->cancel_flag = _cancel_ptr;\n`;
	status.code += `\t_future->result_slot = _result_ptr;\n`;
	// The last release frees an unconsumed fat-string result (see the
	// runtime's __nomen_future_release).
	status.code += `\t_future->slot_fat = ${slot_c_type === "nomen_string" ? 1 : 0};\n`;
	status.code += `\t_future->slot_free = ${emit_slot_free(node, status, id)};\n`;
	status.code += `\t_future->watch_fail = 0;\n`;
	status.code += `\t_future->name = ${task_label_c(call)};\n\t_future->cancel_seen = 0;\n`;
	status.code += `\t_future->fiber_waiters = NULL;\n`;
	status.code += `\t_future->owning_fiber = NULL;\n`;
	// One reference: this instance. The launch (or #destroy) releases it.
	status.code += `\t_future->refs = 1;\n`;
	status.code += `\t_args->future = _future;\n`;
	status.code += `\tstruct nomen_closure *_closure = (struct nomen_closure *)malloc(sizeof(struct nomen_closure));\n`;
	status.code += `\t*_closure = ${desc_name};\n`;
	status.code += `\t_closure->env = _args;\n`;
	status.code += `\t_closure->owned = 1;\n`;
	status.code += `\t_future->owner_args = _closure;\n`;
	// The instance: zeroed first, the handles, then — for the generalized
	// Awaitable flavor — the trait vtable (the instance is
	// trait-dispatchable; Thread/Coroutine keep their vtable-less emission).
	// A CLASS spawns a heap instance and yields the pointer; a value-struct
	// spawnable (a `Spawnable` mv struct — STRUCT_PLAN_3 Phase R) builds
	// the inline value: the declaration side types the initializer as the
	// struct itself, so the statement expression must yield the struct, not
	// a pointer to it. Only a class carries an embedded `_vt`.
	const emit_instance_fields = (access: string): void => {
		status.code += `\t${access}task = (unsigned long long)_closure;\n`;
		status.code += `\t${access}result_slot = (unsigned long long)_result_ptr;\n`;
		status.code += `\t${access}cancel_flag = (unsigned long long)_cancel_ptr;\n`;
		status.code += `\t${access}future = (unsigned long long)_future;\n`;
		if (info.has_started) status.code += `\t${access}started = 0;\n`;
		emit_nursery_capture_c(status, kind, (field, expr) => {
			status.code += `\t${access}${field} = ${expr};\n`;
		});
	};
	if (info.is_class) {
		status.code += `\tstruct ${mono_name} *_self = (struct ${mono_name} *)malloc(sizeof(struct ${mono_name}));\n`;
		status.code += `\tmemset(_self, 0, sizeof(struct ${mono_name}));\n`;
		if (info.traits)
			status.code += `\textern void *_${mono_name}_traits[];\n\t_self->_vt = &_${mono_name}_traits;\n`;
		emit_instance_fields("_self->");
		status.code += `\t_self;\n`;
	} else {
		status.code += `\tstruct ${mono_name} _inst;\n`;
		status.code += `\tmemset(&_inst, 0, sizeof(struct ${mono_name}));\n`;
		// Constructed stamp (see build_struct_node's init paths): `_vt`
		// non-zero marks a constructed instance so a mv Buffer's
		// per-slot destroy can skip zeroed empty cap slots.
		if (info.traits)
			status.code += `\textern void *_${mono_name}_traits[];\n\t_inst._vt = &_${mono_name}_traits;\n`;
		else status.code += `\t_inst._vt = (void *)1;\n`;
		emit_instance_fields("_inst.");
		status.code += `\t_inst;\n`;
	}
	status.code += `})\n`;
}

/**
 * LEXICAL NURSERY CAPTURE (ASYNC.md): a construction lexically
 * inside an `async` block stores the block's tracking-slot pointers in the
 * instance, so `.start()` — an ordinary method on the spawnable —
 * registers the future with the scope that CREATED the deferred call rather
 * than wherever the launch happens. Library spawnables only: Thread/Coroutine
 * carry the three capture fields (the generalized Awaitable flavor's field
 * contract predates them and keeps its historical emission).
 */
export function emit_nursery_capture_c(
	status: BuildStatus,
	kind: string,
	emit_field: (field: string, expr: string) => void,
): void {
	const nursery_id = status.nursery_stack?.at(-1);
	if (nursery_id === undefined || (kind !== "Thread" && kind !== "Coroutine")) return;
	emit_field("nursery_futures", `(unsigned long long)&__nomen_nursery_${nursery_id}_futures`);
	emit_field("nursery_count", `(unsigned long long)&__nomen_nursery_${nursery_id}_count`);
	emit_field("nursery_cap", `(unsigned long long)&__nomen_nursery_${nursery_id}_cap`);
}

/**
 * The Phase 3c function-value construction (`Thread(() => work(n))` /
 * `Thread(job)` with a zero-argument func-typed local): the task closure is
 * an ADAPTER over the given closure. The adapter env carries the user
 * closure pointer plus the machinery; the trampoline calls the user closure
 * through the descriptor ABI (`code(env)` — a zero-arg function value takes
 * no further arguments), stores the result, disposes the user closure (the
 * task owns it — for a literal it was fresh, for a local the construction
 * moved it), and completes the future. A `string` result is strdup'd into
 * the slot: a capturing lambda's returned string aliases its env, which the
 * dispose would otherwise free under the Task's feet. For class/trait/
 * value-struct results the user closure is NOT disposed — a returned
 * instance may alias the env's captures, and the codebase's posture is
 * leak-never-dangle.
 */
function build_fn_value_ctor(
	node: FunctionCallNode,
	status: BuildStatus,
	id: number,
	kind: string,
	info: { mono_name: string; has_started: boolean; traits: boolean; is_class: boolean },
) {
	const fn_value = node.params[0];
	const task_c = spawn_task_c_types(node.function_return_type, status);
	const { returns_value, c_ret_type, slot_c_type } = task_c;
	const struct_name = `__nomen_spawn_${id}_args`;
	const tramp_name = `__nomen_spawn_${id}_trampoline`;
	const desc_name = `__nomen_spawn_${id}_descriptor`;
	const mono_name = info.mono_name;
	// A `string` result needs ownership care: a capturing lambda's returned
	// string may ALIAS its env (returning a captured string), which the
	// adapter's dispose would free under the Task's feet. For a LITERAL the
	// capture set is known: compare the result against each captured string
	// — an alias is duplicated into the slot (the env keeps its original,
	// disposed with the closure); anything else is transferred as-is (the
	// Task machinery owns the slot's buffer). For a moved local or a named
	// function the closure is opaque: duplicate and LEAK the original
	// (leak-never-dangle; bounded at one per run).
	const dup_result = returns_value && node.function_return_type?.name === "string";
	const lambda = fn_value.node_type === "func" ? (fn_value as FunctionNode) : undefined;
	const string_caps = lambda
		? (lambda.captures ?? []).filter(
				(c) => c.type.name === "string" && !c.type.is_view && !c.type.is_array,
			)
		: [];
	let result_store: string;
	if (!dup_result) {
		result_store = `*(a->result_slot) = _r;`;
	} else if (lambda && string_caps.length === 0) {
		// A literal with no captured strings: the result cannot alias the
		// env — transfer it.
		result_store = `*(a->result_slot) = _r;`;
	} else if (lambda) {
		const env_name = emit_closure_env_type(lambda, status);
		const checks = string_caps
			.map(
				(c) =>
					`_r.ptr == (char *)((struct ${env_name} *)a->fn->env)->${c_function_name(c.name)}.ptr`,
			)
			.join(" || ");
		result_store = `*(a->result_slot) = (${checks}) ? nomen_str_dup(_r) : _r;`;
	} else {
		result_store = `*(a->result_slot) = nomen_str_dup(_r);`;
	}

	// The adapter env: the user closure + the machinery fields the
	// trampoline and the Task handle share.
	let header = `struct ${struct_name} {\n`;
	header += `\tstruct nomen_closure *fn;\n`;
	header += `\t${slot_c_type} *result_slot;\n`;
	header += `\tunsigned long long *cancel_flag;\n`;
	header += `\tstruct nomen_future *future;\n`;
	header += `};\n`;
	header += `static void ${tramp_name}(struct nomen_closure *_c) {\n`;
	header += `\tstruct ${struct_name} *a = (struct ${struct_name} *)_c->env;\n`;
	header += `\t__nomen_set_cancel_flag(a->cancel_flag);\n`;
	if (returns_value) {
		header += `\t${c_ret_type} _r = ((${c_ret_type} (*)(void *))a->fn->code)(a->fn->env);\n`;
		header += `\t${result_store}\n`;
	} else {
		header += `\t((void (*)(void *))a->fn->code)(a->fn->env);\n`;
	}
	header += `\t__nomen_set_cancel_flag(NULL);\n`;
	if (
		!returns_value ||
		dup_result ||
		is_wrapped_array_result(node.function_return_type) ||
		(!is_class_or_trait_ret(node, status) && !is_struct_ret(node, status))
	) {
		header += `\t__nomen_closure_dispose(a->fn);\n`;
	}
	header += `\t__nomen_future_complete(a->future);\n`;
	header += `\t__nomen_future_release(a->future);\n`;
	header += `}\n`;
	header += `static struct nomen_closure ${desc_name} = { (void *)${tramp_name}, NULL, 0, NULL };\n`;
	status.headers += header;

	// Statement expression: build the function value, wrap it in the
	// adapter closure, construct the instance.
	status.code += `({\n`;
	status.code += `\tstruct nomen_closure *_user_fn = `;
	const resolved_fn = (
		fn_value as unknown as { resolved_function?: import("../nodes/FunctionNode.ts").default }
	).resolved_function;
	if (fn_value.node_type === "func") {
		// A lambda literal: the definition + descriptor (heap when
		// capturing, static when capture-free).
		build_node(fn_value, status);
	} else if (resolved_fn) {
		// A named function / capture-free declaration lambda: its
		// thunk-backed static descriptor (nothing to own, nothing to mv).
		status.code += materialize_func_value(resolved_fn, status);
	} else {
		// A func-typed local: the stored descriptor, MOVED into the task.
		build_node(fn_value, status);
	}
	status.code += `;\n`;
	// A func-typed LOCAL was moved into the task: its scope-exit
	// free-if-owned arm must skip it (the adapter owns the closure now).
	if (fn_value.node_type === "value" && (fn_value as unknown as { is_moved?: boolean }).is_moved) {
		const name = (fn_value as unknown as { value: string }).value;
		if (!status.moved) status.moved = new Set();
		status.moved.add(name);
	}
	status.code += `\t${slot_c_type} *_result_ptr = (${slot_c_type} *)${returns_value ? `malloc(sizeof(${slot_c_type}))` : "malloc(16)"};\n`;
	status.code += `\tmemset(_result_ptr, 0, ${returns_value ? `sizeof(${slot_c_type})` : "16"});\n`;
	status.code += `\tunsigned long long *_cancel_ptr = __nomen_cancel_cell_new();\n`;
	status.code += `\tstruct nomen_future *_future = (struct nomen_future *)calloc(1, sizeof(struct nomen_future));\n`;
	status.code += `\tpthread_mutex_init(&_future->mu, NULL);\n`;
	status.code += `\tpthread_cond_init(&_future->cv, NULL);\n`;
	status.code += `\t_future->done = 0;\n`;
	status.code += `\t_future->cancel_flag = _cancel_ptr;\n`;
	status.code += `\t_future->result_slot = _result_ptr;\n`;
	// dup_result is exactly "the result is a fat string" here (see its
	// definition); the last release frees it when never consumed.
	status.code += `\t_future->slot_fat = ${dup_result ? 1 : 0};\n`;
	status.code += `\t_future->slot_free = ${emit_slot_free(node, status, id)};\n`;
	status.code += `\t_future->watch_fail = 0;\n`;
	status.code += `\t_future->name = ${task_label_c(fn_value)};\n\t_future->cancel_seen = 0;\n`;
	status.code += `\t_future->fiber_waiters = NULL;\n`;
	status.code += `\t_future->owning_fiber = NULL;\n`;
	status.code += `\t_future->refs = 1;\n`;
	status.code += `\tstruct nomen_closure *_closure = (struct nomen_closure *)malloc(sizeof(struct nomen_closure));\n`;
	status.code += `\t*_closure = ${desc_name};\n`;
	status.code += `\tstruct ${struct_name} *_args = (struct ${struct_name} *)malloc(sizeof(struct ${struct_name}));\n`;
	status.code += `\t_args->fn = _user_fn;\n`;
	status.code += `\t_args->result_slot = _result_ptr;\n`;
	status.code += `\t_args->cancel_flag = _cancel_ptr;\n`;
	status.code += `\t_args->future = _future;\n`;
	status.code += `\t_closure->env = _args;\n`;
	status.code += `\t_closure->owned = 1;\n`;
	status.code += `\t_future->owner_args = _closure;\n`;
	// The instance: classes yield a heap pointer, value-struct spawnables
	// (a `Spawnable` mv struct) the inline value — see the call form.
	const emit_instance_fields = (access: string): void => {
		status.code += `\t${access}task = (unsigned long long)_closure;\n`;
		status.code += `\t${access}result_slot = (unsigned long long)_result_ptr;\n`;
		status.code += `\t${access}cancel_flag = (unsigned long long)_cancel_ptr;\n`;
		status.code += `\t${access}future = (unsigned long long)_future;\n`;
		if (info.has_started) status.code += `\t${access}started = 0;\n`;
		emit_nursery_capture_c(status, kind, (field, expr) => {
			status.code += `\t${access}${field} = ${expr};\n`;
		});
	};
	if (info.is_class) {
		status.code += `\tstruct ${mono_name} *_self = (struct ${mono_name} *)malloc(sizeof(struct ${mono_name}));\n`;
		status.code += `\tmemset(_self, 0, sizeof(struct ${mono_name}));\n`;
		if (info.traits)
			status.code += `\textern void *_${mono_name}_traits[];\n\t_self->_vt = &_${mono_name}_traits;\n`;
		emit_instance_fields("_self->");
		status.code += `\t_self;\n`;
	} else {
		status.code += `\tstruct ${mono_name} _inst;\n`;
		status.code += `\tmemset(&_inst, 0, sizeof(struct ${mono_name}));\n`;
		// Constructed stamp (see build_struct_node's init paths): `_vt`
		// non-zero marks a constructed instance so a mv Buffer's
		// per-slot destroy can skip zeroed empty cap slots.
		if (info.traits)
			status.code += `\textern void *_${mono_name}_traits[];\n\t_inst._vt = &_${mono_name}_traits;\n`;
		else status.code += `\t_inst._vt = (void *)1;\n`;
		emit_instance_fields("_inst.");
		status.code += `\t_inst;\n`;
	}
	status.code += `})\n`;
}

/** Whether the wrapped function value returns a CLASS or TRAIT (pointer
 *  result that may alias the closure env's captures). */
function is_class_or_trait_ret(node: FunctionCallNode, status: BuildStatus): boolean {
	const name = node.function_return_type?.name;
	if (!name) return false;
	return (
		!!structs_named(status.structs, name).find((s) => s.is_class) ||
		!!status.traits.find((t) => t.name === name)
	);
}

/** Whether the wrapped function value returns a value STRUCT (a byte result
 *  whose heap fields may alias the closure env's captures). */
function is_struct_ret(node: FunctionCallNode, status: BuildStatus): boolean {
	const name = node.function_return_type?.name;
	if (!name) return false;
	return !!structs_named(status.structs, name).find((s) => !s.is_class && !s.is_simple_type);
}

/**
 * Emit this site's unread-result freer (build_common/result_slot_free.ts)
 * and return the expression for the future's `slot_free`.
 */
function emit_slot_free(node: FunctionCallNode, status: BuildStatus, id: number | string): string {
	const name = `__nomen_spawn_${id}_slot_free`;
	const fn = result_slot_free_c(node.function_return_type, status, name);
	if (!fn) return "NULL";
	status.headers += fn;
	return name;
}
