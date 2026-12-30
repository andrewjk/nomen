import {
	spawn_ctor_class_name,
	spawn_instance_info,
	spawn_task_c_types,
} from "../build_c/build_magic_ctor.ts";
import { spawn_arg_types } from "../build_c/build_spawn_node.ts";
import { WEAK_PROTOTYPES } from "../build_c/build_spawn_node.ts";
import type BuildStatus from "../build_c/BuildStatus.ts";
import c_function_name from "../build_c/utils/c_function_name.ts";
import c_type from "../build_c/utils/c_type.ts";
import { c_env_field_type, emit_closure_env_type } from "../build_c/utils/closure_env.ts";
import { should_emit_definition } from "../build_c/utils/is_system_definition.ts";
import { task_label_c } from "../build_common/cancel_watch_runtime.ts";
import { has_destroy } from "../build_common/destroy_analysis.ts";
import { struct_needs_auto_destroy } from "../build_common/destroy_analysis.ts";
import emission_label from "../build_common/emission_label.ts";
import { mono_type_name } from "../build_common/mono_name.ts";
import { is_wrapped_array_result, result_slot_free_c } from "../build_common/result_slot_free.ts";
import { spawn_env_destroys_moved_arg } from "../build_common/spawn_moved_arg.ts";
import { param_is_string_transfer } from "../build_common/string_transfer.ts";
import { structs_named } from "../build_common/structs_named.ts";
import type FunctionCallNode from "../nodes/FunctionCallNode.ts";
import type FunctionNode from "../nodes/FunctionNode.ts";
import type Type from "../nodes/Type.ts";
import type ValueNode from "../nodes/ValueNode.ts";
import { emit_address_of } from "./build_access_node.ts";
import { emit_struct_address_param } from "./build_declaration_node.ts";
import build_node from "./build_node.ts";
import { ensure_concurrency_runtime_a64, ensure_weak_runtime_a64 } from "./build_spawn_node.ts";
import { emit_strdup } from "./utils/audit.ts";
import { mark_moved_if_struct, transfer_string_donor } from "./utils/auto_destroy.ts";
import { emit_descriptor_address, materialize_func_value_a64 } from "./utils/closure_a64.ts";
import { emit_asm, ensure_newline } from "./utils/code_buffer.ts";
import emit_fixed_array_arg from "./utils/fixed_array_arg.ts";
import { emit_var_address } from "./utils/stack_var.ts";
import { allocate_stack_space } from "./utils/stack_var.ts";
import { get_enum_size, get_struct_size } from "./utils/struct_layout.ts";
import { emit_view_string_arg } from "./utils/view_value.ts";

// Allocate and zero the task's result cell. `Task.result()`'s register
// path loads and zeroes a 16-byte pair (a fat string's ptr/len), so the
// cell is never smaller than that even for an 8-byte or narrower scalar —
// sizing it `sizeof(T)` would read and write past the allocation.
function result_cell_c(slot_c_type: string, returns_value: boolean): string {
	const size = returns_value ? `(sizeof(${slot_c_type}) > 16 ? sizeof(${slot_c_type}) : 16)` : "16";
	return `\ta->result_slot = (${slot_c_type} *)malloc(${size});\n\tmemset(a->result_slot, 0, ${size});\n`;
}

// Destroy symbols already exported for env destructors, per build.
const exported_destroys = new WeakMap<BuildStatus, Set<string>>();

/** Mono struct methods are file-local asm labels: export an underscored
 *  global alias (once per program) so the companion's C call links. One that
 *  lives in the prebuilt System object is already exported there. */
function export_destroy(status: BuildStatus, fn: string): void {
	const struct = status.structs.find((s) => `${s.name}_destroy` === fn);
	if (
		struct &&
		!should_emit_definition(struct, status.emit_mode, status.structs, status.system_struct_names)
	) {
		return;
	}
	let exported = exported_destroys.get(status);
	if (!exported) {
		exported = new Set();
		exported_destroys.set(status, exported);
	}
	if (exported.has(fn)) return;
	exported.add(fn);
	emit_asm(status, `.globl _${fn}\n_${fn} = ${fn}\n`);
}

/**
 * The `Spawnable` construction (the deferred-call special form — the library
 * `Thread(fn(args))` / `Coroutine(fn(args))`, or any other `Spawnable`
 * conformer; docs/ASYNC.md, "The construction special form"),
 * aarch64 backend: the per-site
 * trampoline and a constructor helper are emitted as C in the companion
 * file; the assembly stages the wrapped call's arguments and calls the
 * helper, which packs the env, allocates the future machinery, builds the
 * task closure, constructs the mono instance, and returns it.
 */
/**
 * A value-struct result of 9–16 bytes rides x0/x1 under AAPCS, but a Nomen
 * function writes every composite result through the x8 sret pointer. The
 * companion trampoline therefore calls it as returning this wrapper, padded
 * past 16 bytes, so the C call passes x8 (the callee writes the struct into
 * `.v`). Named per struct so every site's declaration of one callee agrees.
 * Returns the wrapper's C type and its (guarded) definition.
 */
function small_struct_result_wrapper(
	function_return_type: Type | undefined,
	c_ret_type: string,
	status: BuildStatus,
): { type: string; definition: string } | undefined {
	if (!function_return_type?.name || !c_ret_type.startsWith("struct ")) return undefined;
	if (c_ret_type.endsWith("*")) return undefined;
	const name = mono_type_name(function_return_type);
	// A payload enum (a `T ! E` result is the `Result` enum) returns through
	// x8 exactly like a struct.
	const size = status.enums.some((e) => e.name === name && e.has_associated_data)
		? get_enum_size(name, status)
		: get_struct_size(name, status);
	if (size <= 8 || size > 16) return undefined;
	const tag = `__nomen_sret_${name}`;
	const guard = `NOMEN_SRET_${name}`;
	return {
		type: `struct ${tag}`,
		definition: `#ifndef ${guard}\n#define ${guard}\nstruct ${tag} {\n\t${c_ret_type} v;\n\tunsigned long long _pad[2];\n};\n#endif\n`,
	};
}

/**
 * The companion's C types for a task result. A payload enum (a `T ! E`
 * result is the `Result` enum) is carried as opaque words of its NATIVE
 * size: the companion's C enum struct uses 4-byte tags, so its size and
 * field offsets differ from the aarch64 layout (8-byte tags) — a composed
 * error set (`out T ! A, B`) came out 12 bytes in C against 24 natively,
 * and the trampoline read a register return the callee never made. The
 * trampoline only moves the value into the slot, so bytes are enough.
 */
function companion_task_c_types(
	function_return_type: Type | undefined,
	status: BuildStatus,
): { returns_value: boolean; c_ret_type: string; slot_c_type: string; definition: string } {
	const types = spawn_task_c_types(function_return_type, status, true);
	const name = function_return_type?.name ? mono_type_name(function_return_type) : "";
	const payload_enum =
		types.returns_value &&
		status.enums.some((e) => e.name === name && e.has_associated_data && !e.is_generic);
	if (!payload_enum) return { ...types, definition: "" };
	const words = Math.max(1, Math.ceil(get_enum_size(name, status) / 8));
	const tag = `__nomen_enum_words_${name}`;
	const guard = `NOMEN_ENUM_WORDS_${name}`;
	const type = `struct ${tag}`;
	return {
		returns_value: true,
		c_ret_type: type,
		slot_c_type: type,
		definition: `#ifndef ${guard}\n#define ${guard}\n${type} {\n\tunsigned long long w[${words}];\n};\n#endif\n`,
	};
}

export default function build_magic_ctor_node(node: FunctionCallNode, status: BuildStatus) {
	// `WeakHandle<T>(obj)` (STRUCT_PLAN_3 N3): a companion-C helper with the
	// sret convention (x8 = &out, x0 = obj) writes the 16-byte handle VALUE;
	// the declaration's struct-return machinery presets x8.
	if (node.is_weak_ctor) {
		build_weak_ctor_a64(node, status);
		return;
	}
	const kind = spawn_ctor_class_name(node);
	const info = spawn_instance_info(node, status);
	const call = node.params[0] as FunctionCallNode;
	const id = status.spawn_counter ?? 0;
	status.spawn_counter = id + 1;

	ensure_concurrency_runtime_a64(status);

	// Phase 3c: the zero-argument function-value form — the task closure is
	// an adapter over the given closure (see the C backend's build_fn_value_ctor).
	if (node.is_func_value_ctor) {
		build_fn_value_ctor_a64(node, status, id, kind, info);
		return;
	}

	const label = emission_label(call.resolved_function ?? call);
	// A name the C library also defines (`log`, `sqrt`) gets a distinct C
	// identifier, so the companion's declaration doesn't clash with libc's;
	// an asm label binds it to the assembly's own (unrenamed) symbol.
	const func_name = c_function_name(label);
	const func_asm_label = func_name === label ? "" : ` __asm__("${label}")`;

	const helper_name = `nomen_spawn_${id}_ctor`;
	const tramp_name = `__nomen_spawn_${id}_trampoline`;
	const desc_name = `__nomen_spawn_${id}_descriptor`;
	const struct_name = `__nomen_spawn_${id}_args`;

	const nursery_id = status.nursery_stack?.at(-1);
	const nursery_off =
		nursery_id !== undefined ? status.nursery_offsets?.get(nursery_id) : undefined;
	const capture = nursery_capture_a64(status, kind);

	// Arg C types (fat strings ride the 16-byte nomen_string pair; views the
	// 16-byte nomen_view pair — both stage as two words; struct/class/trait
	// args are POINTERS to the env's storage). The type comes from the
	// CALLEE's declared parameter whenever it resolves (spawn_arg_types —
	// the same source the C backend reads): an argument's own node type can
	// differ (an int literal `21` for a `uint64` param lowers to `long`),
	// which made two construction sites of one callee in the same TU emit
	// conflicting forward declarations of it and clang rejected the
	// companion.
	//
	// N1a R1 env-ownership classification per arg (mirrors the C backend's
	// OwnedArg kinds):
	//   - "string": duplicated at pack (`nomen_str_dup`), freed by the env
	//     destructor — a raw pair copy would alias the caller's buffer.
	//   - "view": the (ptr, len) pair is the borrow — stored as-is (the R3
	//     freeze bounds the source inside a nursery).
	//   - "struct-copy": a value struct the env OWNS — the helper mallocs a
	//     copy (string fields strdup'd) and the destructor destroys + frees
	//     it. This is the transfer shape (`mv T` params), the non-nursery
	//     shape (no join to bound a borrow), and the mono-clone fallback
	//     (clones never re-run the checker's region stamping).
	//   - "struct-borrow": a region-checked borrow (the checker stamped
	//     `region_borrowed_args` — a mv struct passed bare inside an
	//     `async { }` block) — the helper stores the donor's pointer; the
	//     env owns nothing and the R3 freeze keeps the donor const.
	//   - "ref": the address of a scalar or fixed-size array lent by `ref`.
	//   - "plain": a scalar word.
	const arg_types = spawn_arg_types(call, status);
	const region_borrowed = new Set(call.region_borrowed_args ?? []);
	type ArgClass =
		| "string"
		| "string-transfer"
		| "view"
		| "struct-copy"
		| "struct-borrow"
		| "ref"
		| "plain";
	const arg_classes: ArgClass[] = [];
	const arg_c_types: string[] = [];
	const struct_mono_names: string[] = [];
	const struct_owns: boolean[] = [];
	const struct_string_fieldss: string[][] = [];
	const is_value_struct_arg: boolean[] = [];
	const callee_non_self_params = call.resolved_function?.params?.filter((p) => !p.is_self_param);
	for (let i = 0; i < call.params.length; i++) {
		const t = arg_types[i];
		const mono_name = mono_type_name(t);
		const is_class = !!structs_named(status.structs, mono_name).find((s) => s.is_class);
		const is_trait = !!status.traits.find((tr) => tr.name === mono_name);
		const is_struct = !!structs_named(status.structs, mono_name).find((s) => !s.is_simple_type);
		if (t.name === "string" && !t.is_view && !t.is_array) {
			// D3 transfer: a `mv string` argument to the wrapped call hands
			// the buffer to the CALLEE — the env packs the pair raw and owns
			// nothing (the callee's param teardown frees it). A plain string
			// arg stays caller-owned: the env deep-copies it and the env
			// destructor frees the copy.
			const callee_mv_string = param_is_string_transfer(
				call.resolved_function,
				callee_non_self_params?.[i],
			);
			arg_classes.push(callee_mv_string ? "string-transfer" : "string");
			arg_c_types.push("nomen_string");
			struct_mono_names.push("");
			struct_owns.push(false);
			struct_string_fieldss.push([]);
			is_value_struct_arg.push(false);
		} else if (t.is_view && !t.is_array) {
			arg_classes.push("view");
			arg_c_types.push("nomen_view");
			struct_mono_names.push("");
			struct_owns.push(false);
			struct_string_fieldss.push([]);
			is_value_struct_arg.push(false);
		} else if (t.is_array && !t.is_view) {
			// Whatever it holds, an array rides as its address.
			const is_lent = region_borrowed.has(i) && t.storage_kind === "stack_array";
			arg_classes.push(is_lent ? "ref" : "plain");
			arg_c_types.push("void *");
			struct_mono_names.push("");
			struct_owns.push(false);
			struct_string_fieldss.push([]);
			is_value_struct_arg.push(false);
		} else if (is_class || is_trait) {
			// A CLASS/TRAIT arg is a SHARED POINTER (the Sendable contract):
			// the env stores the instance pointer as-is and owns nothing —
			// malloc-copying (let alone freeing) a shared instance would
			// corrupt every other holder.
			arg_classes.push("plain");
			arg_c_types.push(`struct ${mono_name} *`);
			struct_mono_names.push("");
			struct_owns.push(false);
			struct_string_fieldss.push([]);
			is_value_struct_arg.push(false);
		} else if (is_struct) {
			const borrow = region_borrowed.has(i);
			arg_classes.push(borrow ? "struct-borrow" : "struct-copy");
			arg_c_types.push(`struct ${mono_name} *`);
			is_value_struct_arg.push(true);
			struct_mono_names.push(mono_name);
			const st = structs_named(status.structs, mono_name).find((s) => !s.is_simple_type);
			if (st) {
				struct_owns.push(has_destroy(st) || struct_needs_auto_destroy(st, status));
				struct_string_fieldss.push(
					st.fields
						.filter(
							(f) =>
								f.type.name === "string" && !f.type.is_view && !f.type.is_array && !f.type.is_ref,
						)
						.map((f) => f.name),
				);
			} else {
				struct_owns.push(false);
				struct_string_fieldss.push([]);
			}
		} else if (region_borrowed.has(i)) {
			arg_classes.push("ref");
			arg_c_types.push("void *");
			struct_mono_names.push("");
			struct_owns.push(false);
			struct_string_fieldss.push([]);
			is_value_struct_arg.push(false);
		} else {
			arg_classes.push("plain");
			// A float rides an x register here (its bits, as everywhere in
			// this backend's calls), so the helper and the trampoline carry
			// the bits: a C `double` would read and pass d0 instead.
			const ct = c_type(mono_name);
			arg_c_types.push(ct === "double" || ct === "float" ? "unsigned long long" : ct);
			struct_mono_names.push("");
			struct_owns.push(false);
			struct_string_fieldss.push([]);
			is_value_struct_arg.push(false);
		}
	}
	const has_env_destroy = arg_classes.some((c) => c === "string" || c === "struct-copy");
	// A `mv x` struct argument MOVES into the env: the bytes transfer as-is
	// (no string-field dups — the buffers go with them) and the donor's
	// scope-exit destroy is dropped, so a moved socket or file handle is
	// released exactly once, by the env destructor.
	// When the callee won't tear the moved struct down (its body passes the
	// param on), the env is the last owner and destroys it — but only via an
	// explicit `#destroy`: auto destroys are emitted on demand and may not
	// exist (see the env-destroy note below).
	const env_destroys_moved = call.params.map((_, i) => {
		const st = structs_named(status.structs, struct_mono_names[i]).find((s) => !s.is_simple_type);
		return (
			!!st &&
			has_destroy(st) &&
			spawn_env_destroys_moved_arg(call, i, st.name, status.structs, status.traits)
		);
	});
	const moved_struct_arg = call.params.map(
		(p, i) =>
			arg_classes[i] === "struct-copy" &&
			!!call.move_param_indices?.includes(i) &&
			p.node_type === "value",
	);

	const return_type_name = node.function_return_type?.name;
	const returns_value = !!(
		return_type_name &&
		return_type_name !== "void" &&
		return_type_name !== "?"
	);
	const {
		c_ret_type,
		slot_c_type,
		definition: ret_definition,
	} = companion_task_c_types(node.function_return_type, status);
	const mono_name = info.mono_name;

	// --- Companion C: trampoline + descriptor + constructor helper ---
	let c = `// --- spawn construction site ${id} (${kind}) ---\n`;
	c += ret_definition;
	const slot_free = result_slot_free_c(
		node.function_return_type,
		status,
		`__nomen_spawn_${id}_slot_free`,
		(fn) => export_destroy(status, fn),
	);
	if (slot_free) c += slot_free;
	// The generalized Awaitable instance is trait-dispatchable: the helper
	// installs the class's traits table (foreign — the table lives in the
	// emitted data segment; Thread/Coroutine keep their vtable-less emission).
	if (info.traits) {
		c += `extern void *${mono_name}_traits[];\n`;
	}
	if (has_env_destroy) {
		// The companion cannot see main.h, where build.ts emits
		// nomen_str_dup — carry a guarded local definition.
		c += `#ifndef NOMEN_STR_DUP\n#define NOMEN_STR_DUP\nstatic nomen_string nomen_str_dup(nomen_string s) {\n\tchar *p = (char *)malloc(s.len + 1);\n\tmemcpy(p, s.ptr, s.len);\n\tp[s.len] = 0;\n\tnomen_string r = { p, s.len };\n\treturn r;\n}\n#endif\n`;
	}
	const sret_wrapper = small_struct_result_wrapper(node.function_return_type, c_ret_type, status);
	if (sret_wrapper) c += sret_wrapper.definition;
	c += `${sret_wrapper?.type ?? c_ret_type} ${func_name}(`;
	for (let i = 0; i < arg_c_types.length; i++) {
		if (i > 0) c += ", ";
		c += `${arg_c_types[i]}`;
	}
	c += `)${func_asm_label};\n`;
	c += `struct ${struct_name} {\n`;
	for (let i = 0; i < arg_c_types.length; i++) {
		c += `\t${arg_c_types[i]} arg${i};\n`;
	}
	c += `\t${slot_c_type} *result_slot;\n`;
	c += `\tunsigned long long *cancel_flag;\n`;
	c += `\tstruct nomen_future *future;\n`;
	c += `};\n`;
	// The env destructor (Phase 3d; N1a R1): frees each duplicated string,
	// destroys + frees each env-owned struct copy. Borrowed/view args are
	// skipped — the env aliases the donor and owns nothing.
	if (has_env_destroy) {
		// The aarch64-emitted destroys are plain AAPCS symbols; declare the
		// ones the env calls (a compatible redeclaration is legal C).
		for (let i = 0; i < arg_c_types.length; i++) {
			if (moved_struct_arg[i] && env_destroys_moved[i]) {
				const fn = `${struct_mono_names[i]}_destroy`;
				c += `void ${fn}(struct ${struct_mono_names[i]} *);\n`;
				export_destroy(status, fn);
			}
		}
		c += `static void __nomen_spawn_${id}_env_destroy(void *_p) {\n`;
		c += `\tstruct ${struct_name} *a = (struct ${struct_name} *)_p;\n`;
		for (let i = 0; i < arg_c_types.length; i++) {
			if (arg_classes[i] === "string") c += `\tfree(a->arg${i}.ptr);\n`;
			else if (arg_classes[i] === "struct-copy") {
				// A struct-copy whose struct OWNS heap data: the mono destroy
				// may not exist (auto destroys are emitted on demand — e.g.
				// List_int_destroy is generated only when something asked for
				// it), so the shell is freed WITHOUT the destroy call. The
				// copy's string-field strdups then leak — bounded, never
				// unsound. (The checker routes mv structs to the
				// region-checked borrow inside `async` and rejects them
				// outside, so this arm only serves `mv`-param transfers.)
				if (moved_struct_arg[i] && env_destroys_moved[i]) {
					c += `\t${struct_mono_names[i]}_destroy(a->arg${i});\n`;
				}
				c += `\tfree(a->arg${i});\n`;
			}
		}
		c += `}\n`;
	}
	// Trampoline: closure ABI — the code receives the closure itself; the
	// packed args ride in env. Disposal happens at the future's last release.
	c += `static void ${tramp_name}(struct nomen_closure *_c) {\n`;
	c += `\tstruct ${struct_name} *a = (struct ${struct_name} *)_c->env;\n`;
	c += `\t__nomen_set_cancel_flag(a->cancel_flag);\n`;
	if (returns_value) {
		c += `\t${c_ret_type} _r = ${func_name}(`;
	} else {
		c += `\t${func_name}(`;
	}
	for (let i = 0; i < arg_c_types.length; i++) {
		if (i > 0) c += ", ";
		c += `a->arg${i}`;
	}
	c += sret_wrapper ? `).v;\n` : `);\n`;
	if (returns_value) {
		c += `\t*(a->result_slot) = _r;\n`;
	}
	c += `\t__nomen_set_cancel_flag(NULL);\n`;
	c += `\t__nomen_future_complete(a->future);\n`;
	c += `\t__nomen_future_release(a->future);\n`;
	c += `}\n`;
	c += `static struct nomen_closure ${desc_name} = { (void *)${tramp_name}, NULL, 0, ${
		has_env_destroy ? `(void (*)(void *))__nomen_spawn_${id}_env_destroy` : "NULL"
	} };\n`;
	// Constructor helper: packs env + machinery + closure into an instance
	// of the mono spawn class. A CLASS instance is heap-allocated and
	// returned by pointer; a value-struct spawnable (mv struct with
	// `Spawnable` — STRUCT_PLAN_3 Phase R) is written through the sret `out`
	// parameter (x0) — the same convention the WeakHandle construction
	// uses, with the consuming context's struct-return machinery pointing
	// the destination register.
	const sret = !info.is_class;
	c += sret ? `void ${helper_name}(struct ${mono_name} *out` : `void *${helper_name}(`;
	for (let i = 0; i < arg_c_types.length; i++) {
		if (i > 0 || sret) c += ", ";
		c += `${arg_c_types[i]} arg${i}`;
	}
	// capture.helper_params carries NO leading comma (a zero-argument
	// wrapped call has an empty leading list — emitting it verbatim after
	// `(` produced `ctor(, unsigned long long …)` and clang rejected it).
	if (capture) {
		if (arg_c_types.length > 0 || sret) c += ", ";
		c += capture.helper_params;
	}
	c += `) {\n`;
	c += `\tstruct ${struct_name} *a = (struct ${struct_name} *)malloc(sizeof(struct ${struct_name}));\n`;
	for (let i = 0; i < arg_c_types.length; i++) {
		switch (arg_classes[i]) {
			case "string":
				// The env owns a deep copy of each string arg (Phase 3d).
				c += `\ta->arg${i} = nomen_str_dup(arg${i});\n`;
				break;
			case "struct-copy": {
				// The env owns a malloc'd copy of the struct's bytes with its
				// top-level string fields deep-copied (the transfer shape for
				// `mv` params; the safe shape without a join). The donor
				// arrives as a pointer (struct values travel by reference on
				// this backend), so the copy is a pointee deref.
				const st_name = struct_mono_names[i];
				c += `\ta->arg${i} = (struct ${st_name} *)malloc(sizeof(struct ${st_name}));\n`;
				c += `\t*a->arg${i} = *arg${i};\n`;
				if (!moved_struct_arg[i]) {
					for (const f of struct_string_fieldss[i]) {
						c += `\t{ nomen_string _t = nomen_str_dup(a->arg${i}->${f}); a->arg${i}->${f} = _t; }\n`;
					}
				}
				break;
			}
			default:
				// plain scalars, views (the pair IS the borrow), and
				// region-checked borrows: store the word(s) as-is.
				c += `\ta->arg${i} = arg${i};\n`;
				break;
		}
	}
	c += result_cell_c(slot_c_type, returns_value);
	c += `\ta->cancel_flag = __nomen_cancel_cell_new();\n`;
	c += `\tstruct nomen_future *f = (struct nomen_future *)calloc(1, sizeof(struct nomen_future));\n`;
	c += `\tpthread_mutex_init(&f->mu, NULL);\n`;
	c += `\tpthread_cond_init(&f->cv, NULL);\n`;
	c += `\tf->done = 0;\n`;
	c += `\tf->refs = 1;\n`; // the instance's own reference
	c += `\tf->cancel_flag = a->cancel_flag;\n`;
	c += `\tf->result_slot = a->result_slot;\n`;
	// The last release frees an unconsumed fat-string result (see the
	// runtime's __nomen_future_release).
	c += `\tf->slot_fat = ${slot_c_type === "nomen_string" ? 1 : 0};\n`;
	c += `\tf->slot_free = ${slot_free ? `__nomen_spawn_${id}_slot_free` : "NULL"};\n`;
	c += `\tf->watch_fail = 0;\n`;
	c += `\tf->name = ${task_label_c(call)};\n\tf->cancel_seen = 0;\n`;
	c += `\tf->fiber_waiters = NULL;\n`;
	c += `\tf->owning_fiber = 0;\n`;
	c += `\ta->future = f;\n`;
	c += `\tstruct nomen_closure *cl = (struct nomen_closure *)malloc(sizeof(struct nomen_closure));\n`;
	c += `\t*cl = ${desc_name};\n`;
	c += `\tcl->env = a;\n`;
	c += `\tcl->owned = 1;\n`;
	c += `\tf->owner_args = cl;\n`;
	if (sret) {
		// The sret destination IS the instance storage — no allocation.
		c += `\tstruct ${mono_name} *self = out;\n`;
	} else {
		c += `\tstruct ${mono_name} *self = (struct ${mono_name} *)malloc(sizeof(struct ${mono_name}));\n`;
	}
	c += `\tmemset(self, 0, sizeof(struct ${mono_name}));\n`;
	if (info.traits) c += `\tself->_vt = (void **)${mono_name}_traits;\n`;
	else if (sret) c += `\tself->_vt = (void *)1;\n`; // constructed stamp (value struct)
	c += `\tself->task = (unsigned long long)cl;\n`;
	c += `\tself->result_slot = (unsigned long long)a->result_slot;\n`;
	c += `\tself->cancel_flag = (unsigned long long)a->cancel_flag;\n`;
	c += `\tself->future = (unsigned long long)f;\n`;
	if (info.has_started) c += `\tself->started = 0;\n`;
	if (capture) c += capture.field_stores.join("");
	if (!sret) c += `\treturn self;\n`;
	c += `}\n`;

	if (!status.file_scope_c) status.file_scope_c = "";
	status.file_scope_c += c;

	// --- Assembly: build arg registers and call the constructor helper ---
	emit_asm(status, `// spawn construction site ${id} (${kind})\n`);
	// A value-struct spawnable takes the sret convention: x0 carries the
	// destination address and the packed args shift to x1+. The destination
	// is the consuming context's struct-return preset (a declaration or
	// assignment names its own slot); an expression context gets a fresh
	// temp whose address the value-struct convention leaves in x0. Capture
	// args are Thread/Coroutine-only (both classes), so sret never shifts them.
	const sret_dest = sret ? status.struct_return_buffer_var : undefined;
	const sret_temp =
		sret && !sret_dest ? allocate_stack_space(status, get_struct_size(mono_name, status), 8) : -1;
	const emit_sret_dest = (reg: string): void => {
		if (!sret) return;
		if (sret_dest) emit_var_address(status, reg, sret_dest);
		else emit_asm(status, `add ${reg}, x29, #${sret_temp}\n`);
	};
	const arg_slot: number[] = [];
	let total_arg_slots = 0;
	for (let i = 0; i < call.params.length; i++) {
		arg_slot.push(total_arg_slots);
		total_arg_slots +=
			arg_classes[i] === "string" ||
			arg_classes[i] === "string-transfer" ||
			arg_classes[i] === "view"
				? 2
				: 1;
	}
	// The capture addresses ride as trailing helper arguments: the wrapped
	// call's args fill the leading slots, the three frame addresses the last
	// three (see nursery_capture_a64).
	const capture_base_slot = total_arg_slots;
	if (capture) total_arg_slots += capture.arg_count;

	if (total_arg_slots === 0) {
		emit_sret_dest("x0");
		emit_asm(status, `bl _${helper_name}\n`);
	} else {
		const args_base = allocate_stack_space(status, total_arg_slots * 8, 16);
		for (let i = 0; i < call.params.length; i++) {
			emit_asm(status, `// Build arg${i}\n`);
			if (
				(arg_classes[i] === "struct-copy" || arg_classes[i] === "struct-borrow") &&
				is_value_struct_arg[i]
			) {
				// VALUE-struct args travel by REFERENCE on this backend: stage
				// the donor's ADDRESS (a plain value read would yield the
				// first word), for both the copy and the borrow shapes.
				// Class/trait args keep the plain staging — build_node yields
				// the instance POINTER, which is the value the env stores.
				emit_struct_address_param(call.params[i], status);
			} else if (arg_classes[i] === "view") {
				emit_view_string_arg(call.params[i], status);
			} else if (arg_classes[i] === "ref") {
				// The address an ordinary call passes, an array's first element's.
				const callee_type = callee_non_self_params?.[i]?.type;
				if (!emit_fixed_array_arg(call.params[i], callee_type, true, status, true)) {
					emit_address_of(call.params[i], status);
				}
			} else {
				build_node(call.params[i], status);
				// D3 transfer: materialize a non-heap donor (the env packs the
				// pair raw and the wrapped callee frees it — rodata would
				// crash its teardown).
				if (
					arg_classes[i] === "string-transfer" &&
					call.params[i].node_type === "value" &&
					!status.heap_strings?.has((call.params[i] as ValueNode).value)
				) {
					emit_strdup(status);
				}
			}
			ensure_newline(status);
			emit_asm(status, `str x0, [x29, #${args_base + arg_slot[i] * 8}]\n`);
			if (
				arg_classes[i] === "string" ||
				arg_classes[i] === "string-transfer" ||
				arg_classes[i] === "view"
			) {
				emit_asm(status, `str x1, [x29, #${args_base + (arg_slot[i] + 1) * 8}]\n`);
			}
			// The env owns nothing for a transferred string — the wrapped
			// callee's param teardown frees the buffer — so the donor's own
			// scope-exit free is suppressed (flag-guarded for a conditional
			// staging).
			if (arg_classes[i] === "string-transfer") {
				transfer_string_donor(status, (call.params[i] as ValueNode).value);
			}
			if (moved_struct_arg[i]) mark_moved_if_struct(call.params[i], status);
		}
		// The nursery capture slots hold FRAME ADDRESSES of the enclosing
		// async block's tracking slots (nursery_offsets) — built after the
		// wrapped-call args (only scratch x9 is touched).
		if (capture && nursery_off) {
			const addrs = [nursery_off.futures_off, nursery_off.count_off, nursery_off.cap_off];
			for (let k = 0; k < addrs.length; k++) {
				emit_asm(status, `add x9, x29, #${addrs[k]}\n`);
				emit_asm(status, `str x9, [x29, #${args_base + (capture_base_slot + k) * 8}]\n`);
			}
		}
		// x0 is the sret destination under the value-struct convention, so
		// seven register slots remain for the packed args.
		const NUM_REG_ARGS = sret ? 7 : 8;
		const overflow_count = Math.max(0, total_arg_slots - NUM_REG_ARGS);
		if (overflow_count > 0) {
			const outgoing_size = Math.ceil((overflow_count * 8) / 16) * 16;
			emit_asm(status, `sub sp, sp, #${outgoing_size}\n`);
			for (let k = 0; k < overflow_count; k++) {
				emit_asm(status, `ldr x9, [x29, #${args_base + (NUM_REG_ARGS + k) * 8}]\n`);
				emit_asm(status, `str x9, [sp, #${k * 8}]\n`);
			}
		}
		emit_sret_dest("x0");
		for (let s = 0; s < Math.min(total_arg_slots, NUM_REG_ARGS); s++) {
			emit_asm(status, `ldr x${s + (sret ? 1 : 0)}, [x29, #${args_base + s * 8}]\n`);
		}
		emit_asm(status, `bl _${helper_name}\n`);
		if (overflow_count > 0) {
			const outgoing_size = Math.ceil((overflow_count * 8) / 16) * 16;
			emit_asm(status, `add sp, sp, #${outgoing_size}\n`);
		}
	}
	// The helper may clobber x0's sret address in its body's view — the
	// value-struct convention leaves the instance's ADDRESS in x0 for the
	// consuming context (the declaration slot or the fresh temp).
	emit_sret_dest("x0");
	// x0 = the Thread/Coroutine instance pointer (classes) or the instance's
	// address (value-struct spawnables).
}

/**
 * The Phase 3c function-value construction, aarch64 backend (see the C
 * backend's build_fn_value_ctor): the adapter env/trampoline/descriptor and
 * a constructor helper are emitted as companion C; the assembly builds the
 * function value (a lambda literal's descriptor or a func-typed local's
 * stored descriptor) into x0 and calls the helper, which wraps it and
 * returns the instance.
 */
function build_fn_value_ctor_a64(
	node: FunctionCallNode,
	status: BuildStatus,
	id: number,
	kind: string,
	info: {
		mono_name: string;
		has_started: boolean;
		traits: boolean;
		is_class: boolean;
	},
) {
	const fn_value = node.params[0];
	const helper_name = `nomen_fnval_${id}_ctor`;
	const struct_name = `__nomen_spawn_${id}_args`;
	const tramp_name = `__nomen_spawn_${id}_trampoline`;
	const desc_name = `__nomen_spawn_${id}_descriptor`;
	const mono_name = info.mono_name;

	const return_type_name = node.function_return_type?.name;
	const returns_value = !!(
		return_type_name &&
		return_type_name !== "void" &&
		return_type_name !== "?"
	);
	const is_class_ret = returns_value
		? !!structs_named(status.structs, return_type_name).find((s) => s.is_class)
		: false;
	const is_trait_ret = returns_value
		? !!status.traits.find((t) => t.name === return_type_name)
		: false;
	const is_struct_ret = returns_value
		? !!structs_named(status.structs, return_type_name).find(
				(s) => !s.is_simple_type && !s.is_class,
			)
		: false;
	const {
		c_ret_type,
		slot_c_type,
		definition: ret_definition,
	} = companion_task_c_types(node.function_return_type, status);
	// A `string` result needs ownership care (see the C backend's
	// build_fn_value_ctor): alias vs fresh is decided per capture for a
	// LITERAL; opaque closures duplicate and leak the original
	// (leak-never-dangle).
	const dup_result = returns_value && return_type_name === "string";
	const lambda = fn_value.node_type === "func" ? (fn_value as FunctionNode) : undefined;
	const string_caps = lambda
		? (lambda.captures ?? []).filter(
				(c: { type: { name: string; is_view?: boolean; is_array?: boolean } }) =>
					c.type.name === "string" && !c.type.is_view && !c.type.is_array,
			)
		: [];
	let result_store: string;
	let env_def = "";
	if (!dup_result) {
		result_store = `*(a->result_slot) = _r;`;
	} else if (lambda && string_caps.length === 0) {
		result_store = `*(a->result_slot) = _r;`;
	} else if (lambda) {
		const env_name = emit_closure_env_type(lambda, status);
		const checks = string_caps
			.map(
				(c: { name: string }) =>
					`_r.ptr == (char *)((struct ${env_name} *)a->fn->env)->${c_function_name(c.name)}.ptr`,
			)
			.join(" || ");
		result_store = `*(a->result_slot) = (${checks}) ? nomen_str_dup(_r) : _r;`;
		// The companion cannot see the env typedef (it lives in headers) —
		// carry an identical definition (same field order/layout).
		env_def = `struct ${env_name} {\n`;
		for (const cap of lambda.captures ?? []) {
			env_def += `\t${c_env_field_type(cap.type, status)} ${c_function_name(cap.name)};\n`;
		}
		env_def += `};\n`;
	} else {
		result_store = `*(a->result_slot) = nomen_str_dup(_r);`;
	}
	const dispose_fn =
		!returns_value ||
		dup_result ||
		is_wrapped_array_result(node.function_return_type) ||
		(!is_class_ret && !is_trait_ret && !is_struct_ret);

	let c = `// --- function-value spawn construction site ${id} (${kind}) ---\n`;
	// Trait vtable for the generalized Awaitable flavor (see the call form).
	if (info.traits) {
		c += `extern void *${mono_name}_traits[];\n`;
	}
	c += ret_definition;
	const slot_free = result_slot_free_c(
		node.function_return_type,
		status,
		`__nomen_spawn_${id}_slot_free`,
		(fn) => export_destroy(status, fn),
	);
	if (slot_free) c += slot_free;
	if (env_def) c += env_def;
	if (dup_result) {
		// The companion does not include main.h, where build.ts emits
		// nomen_str_dup — carry a guarded local definition.
		c += `#ifndef NOMEN_STR_DUP\n#define NOMEN_STR_DUP\nstatic nomen_string nomen_str_dup(nomen_string s) {\n\tchar *p = (char *)malloc(s.len + 1);\n\tmemcpy(p, s.ptr, s.len);\n\tp[s.len] = 0;\n\tnomen_string r = { p, s.len };\n\treturn r;\n}\n#endif\n`;
	}
	const fn_sret_wrapper = small_struct_result_wrapper(
		node.function_return_type,
		c_ret_type,
		status,
	);
	if (fn_sret_wrapper) c += fn_sret_wrapper.definition;
	c += `struct ${struct_name} {\n`;
	c += `\tstruct nomen_closure *fn;\n`;
	c += `\t${slot_c_type} *result_slot;\n`;
	c += `\tunsigned long long *cancel_flag;\n`;
	c += `\tstruct nomen_future *future;\n`;
	c += `};\n`;
	c += `static void ${tramp_name}(struct nomen_closure *_c) {\n`;
	c += `\tstruct ${struct_name} *a = (struct ${struct_name} *)_c->env;\n`;
	c += `\t__nomen_set_cancel_flag(a->cancel_flag);\n`;
	if (returns_value && fn_sret_wrapper) {
		c += `\t${c_ret_type} _r = ((${fn_sret_wrapper.type} (*)(void *))a->fn->code)(a->fn->env).v;\n`;
		c += `\t${result_store}\n`;
	} else if (returns_value) {
		c += `\t${c_ret_type} _r = ((${c_ret_type} (*)(void *))a->fn->code)(a->fn->env);\n`;
		c += `\t${result_store}\n`;
	} else {
		c += `\t((void (*)(void *))a->fn->code)(a->fn->env);\n`;
	}
	c += `\t__nomen_set_cancel_flag(NULL);\n`;
	if (dispose_fn) c += `\t__nomen_closure_dispose(a->fn);\n`;
	c += `\t__nomen_future_complete(a->future);\n`;
	c += `\t__nomen_future_release(a->future);\n`;
	c += `}\n`;
	c += `static struct nomen_closure ${desc_name} = { (void *)${tramp_name}, NULL, 0, NULL };\n`;
	const fnval_capture = nursery_capture_a64(status, kind);
	// Value-struct spawnables take the sret convention (see the call form):
	// the instance is written through the leading `out` parameter. Phase R
	// tranche 2: Thread/Coroutine are value structs, so captures and sret DO
	// co-occur (the call form's slot staging already handled both; the
	// fn-value form stages captures in x2-x4 below).
	const fnval_sret = !info.is_class;
	if (fnval_sret) {
		c += `void ${helper_name}(struct ${mono_name} *out, struct nomen_closure *fn${
			fnval_capture ? `, ${fnval_capture.helper_params}` : ""
		}) {\n`;
	} else {
		c += `void *${helper_name}(struct nomen_closure *fn${
			fnval_capture ? `, ${fnval_capture.helper_params}` : ""
		}) {\n`;
	}
	c += `\tstruct ${struct_name} *a = (struct ${struct_name} *)malloc(sizeof(struct ${struct_name}));\n`;
	c += `\ta->fn = fn;\n`;
	c += result_cell_c(slot_c_type, returns_value);
	c += `\ta->cancel_flag = __nomen_cancel_cell_new();\n`;
	c += `\tstruct nomen_future *f = (struct nomen_future *)calloc(1, sizeof(struct nomen_future));\n`;
	c += `\tpthread_mutex_init(&f->mu, NULL);\n`;
	c += `\tpthread_cond_init(&f->cv, NULL);\n`;
	c += `\tf->done = 0;\n`;
	c += `\tf->refs = 1;\n`;
	c += `\tf->cancel_flag = a->cancel_flag;\n`;
	c += `\tf->result_slot = a->result_slot;\n`;
	// dup_result is exactly "the result is a fat string" here; the last
	// release frees it when never consumed.
	c += `\tf->slot_fat = ${dup_result ? 1 : 0};\n`;
	c += `\tf->slot_free = ${slot_free ? `__nomen_spawn_${id}_slot_free` : "NULL"};\n`;
	c += `\tf->watch_fail = 0;\n`;
	c += `\tf->name = ${task_label_c(fn_value)};\n\tf->cancel_seen = 0;\n`;
	c += `\tf->fiber_waiters = NULL;\n`;
	c += `\tf->owning_fiber = 0;\n`;
	c += `\ta->future = f;\n`;
	c += `\tstruct nomen_closure *cl = (struct nomen_closure *)malloc(sizeof(struct nomen_closure));\n`;
	c += `\t*cl = ${desc_name};\n`;
	c += `\tcl->env = a;\n`;
	c += `\tcl->owned = 1;\n`;
	c += `\tf->owner_args = cl;\n`;
	if (fnval_sret) {
		// The sret destination IS the instance storage — no allocation.
		c += `\tstruct ${mono_name} *self = out;\n`;
	} else {
		c += `\tstruct ${mono_name} *self = (struct ${mono_name} *)malloc(sizeof(struct ${mono_name}));\n`;
	}
	c += `\tmemset(self, 0, sizeof(struct ${mono_name}));\n`;
	if (info.traits) c += `\tself->_vt = (void **)${mono_name}_traits;\n`;
	else if (fnval_sret) c += `\tself->_vt = (void *)1;\n`; // constructed stamp (value struct)
	c += `\tself->task = (unsigned long long)cl;\n`;
	c += `\tself->result_slot = (unsigned long long)a->result_slot;\n`;
	c += `\tself->cancel_flag = (unsigned long long)a->cancel_flag;\n`;
	c += `\tself->future = (unsigned long long)f;\n`;
	if (info.has_started) c += `\tself->started = 0;\n`;
	if (fnval_capture) c += fnval_capture.field_stores.join("");
	if (!fnval_sret) c += `\treturn self;\n`;
	c += `}\n`;

	if (!status.file_scope_c) status.file_scope_c = "";
	status.file_scope_c += c;

	// --- Assembly: the function value into x0, call the helper ---
	emit_asm(status, `// function-value spawn construction site ${id} (${kind})\n`);
	const resolved_fn = (fn_value as unknown as { resolved_function?: FunctionNode })
		.resolved_function;
	if (fn_value.node_type === "func") {
		// A lambda literal: the definition + descriptor.
		build_node(fn_value, status);
	} else if (resolved_fn) {
		// A named function / capture-free declaration lambda: its
		// thunk-backed static descriptor.
		const desc = materialize_func_value_a64(resolved_fn, status);
		emit_descriptor_address(status, "x0", desc);
	} else {
		// A func-typed local: the stored descriptor, MOVED into the task.
		build_node(fn_value, status);
	}
	ensure_newline(status);
	// A func-typed LOCAL was moved into the task: its scope-exit
	// free-if-owned arm must skip it.
	if (fn_value.node_type === "value" && (fn_value as unknown as { is_moved?: boolean }).is_moved) {
		const name = (fn_value as unknown as { value: string }).value;
		if (!status.moved) status.moved = new Set();
		status.moved.add(name);
	}
	// The sret destination (declaration/assignment preset, or a fresh temp
	// for expression contexts) occupies x0 at the call; the function value
	// shifts to x1.
	const fnval_sret_dest = fnval_sret ? status.struct_return_buffer_var : undefined;
	const fnval_sret_temp =
		fnval_sret && !fnval_sret_dest
			? allocate_stack_space(status, get_struct_size(mono_name, status), 8)
			: -1;
	const emit_fnval_sret_dest = (reg: string): void => {
		if (!fnval_sret) return;
		if (fnval_sret_dest) emit_var_address(status, reg, fnval_sret_dest);
		else emit_asm(status, `add ${reg}, x29, #${fnval_sret_temp}\n`);
	};
	if (fnval_sret) {
		const fnval_park = allocate_stack_space(status, 8, 8);
		emit_asm(status, `str x0, [x29, #${fnval_park}]\n`);
		emit_fnval_sret_dest("x0");
		emit_asm(status, `ldr x1, [x29, #${fnval_park}]\n`);
		if (fnval_capture) {
			// Phase R tranche 2: Thread/Coroutine are value structs, so sret and
			// the nursery capture now co-occur — the capture frame addresses
			// ride as trailing helper args (x2-x4).
			const fnval_nursery_id = status.nursery_stack?.at(-1);
			const fnval_off =
				fnval_nursery_id !== undefined ? status.nursery_offsets?.get(fnval_nursery_id) : undefined;
			if (fnval_off) {
				emit_asm(status, `add x2, x29, #${fnval_off.futures_off}\n`);
				emit_asm(status, `add x3, x29, #${fnval_off.count_off}\n`);
				emit_asm(status, `add x4, x29, #${fnval_off.cap_off}\n`);
			}
		}
	} else if (fnval_capture) {
		// Nursery capture addresses ride as trailing helper args (x1-x3; the
		// user closure occupies x0).
		const fnval_nursery_id = status.nursery_stack?.at(-1);
		const fnval_off =
			fnval_nursery_id !== undefined ? status.nursery_offsets?.get(fnval_nursery_id) : undefined;
		if (fnval_off) {
			const fnval_park = allocate_stack_space(status, 8, 8);
			emit_asm(status, `str x0, [x29, #${fnval_park}]\n`);
			emit_asm(status, `add x1, x29, #${fnval_off.futures_off}\n`);
			emit_asm(status, `add x2, x29, #${fnval_off.count_off}\n`);
			emit_asm(status, `add x3, x29, #${fnval_off.cap_off}\n`);
			emit_asm(status, `ldr x0, [x29, #${fnval_park}]\n`);
		}
	}
	emit_asm(status, `bl _${helper_name}\n`);
	// Value-struct convention: the instance's ADDRESS is left in x0 for the
	// consuming context.
	emit_fnval_sret_dest("x0");
}

/**
 * LEXICAL NURSERY CAPTURE (ASYNC.md), aarch64 backend. The
 * construction helper is companion C and cannot address the enclosing async
 * block's frame, so the assembly passes the three tracking-slot addresses as
 * trailing helper arguments and the helper stores them into the instance's
 * capture fields — the lexical-at-construction counterpart of the C
 * backend's emit_nursery_capture_c. Applies to Thread/Coroutine only (they
 * carry the capture fields).
 */
function nursery_capture_a64(
	status: BuildStatus,
	kind: string,
): { helper_params: string; field_stores: string[]; arg_count: number } | undefined {
	const nursery_id = status.nursery_stack?.at(-1);
	if (nursery_id === undefined || (kind !== "Thread" && kind !== "Coroutine")) return undefined;
	return {
		// No leading comma — the consumers join this onto their existing
		// parameter list (which may be EMPTY: a zero-argument wrapped call).
		helper_params:
			"unsigned long long nursery_futures, unsigned long long nursery_count, unsigned long long nursery_cap",
		field_stores: [
			`\tself->nursery_futures = nursery_futures;\n`,
			`\tself->nursery_count = nursery_count;\n`,
			`\tself->nursery_cap = nursery_cap;\n`,
		],
		arg_count: 3,
	};
}

/**
 * `WeakHandle<T>(obj)` (STRUCT_PLAN_3 N3), aarch64 backend: a companion-C
 * helper with the PLAIN C ABI — x0 = &out (the handle value the
 * declaration's struct-return machinery points at), x1 = the tracked
 * object — writes the 16-byte handle value.
 */
function build_weak_ctor_a64(node: FunctionCallNode, status: BuildStatus) {
	ensure_weak_runtime_a64(status);
	const obj = node.params[0];
	const mono = mono_type_name(node.type);
	const tracked = node.function_return_type?.name ?? "void";
	const helper_name = `nomen_weak_${status.spawn_counter ?? 0}_ctor`;
	status.spawn_counter = (status.spawn_counter ?? 0) + 1;

	if (!status.file_scope_c) status.file_scope_c = "";
	// The companion cannot see main.h — declare the registry entry points
	// (the same reason nomen_str_dup carries a guarded local def). The
	// prototypes only: WEAK_HEADER (emitted above) already carries the
	// typedef and the allocator macros.
	status.file_scope_c += WEAK_PROTOTYPES;
	status.file_scope_c += `// --- WeakHandle construction (${mono}) ---\n`;
	status.file_scope_c += `void ${helper_name}(struct ${mono} *out, struct ${tracked} *obj) {\n`;
	status.file_scope_c += `\tout->id = __nomen_weak_register(obj);\n`;
	status.file_scope_c += `\tout->gen = __nomen_weak_gen(out->id);\n`;
	// The 16-byte value ALSO returns in x0/x1: an assignment-context RHS
	// reads the registers (the declaration context reads through out).
	status.file_scope_c += `\t*out;\n`;
	status.file_scope_c += `}\n`;

	emit_asm(status, `// WeakHandle<${mono}> construction\n`);
	build_node(obj, status);
	ensure_newline(status);
	// Plain C ABI: x0 = &out (the declaration's struct-return preset — the
	// assignment form is rejected at check time: a handle binds once), x1 =
	// obj. Re-derive x0: staging the argument may have clobbered it.
	const dest = status.struct_return_buffer_var;
	if (dest) {
		emit_asm(status, `mov x1, x0\n`);
		emit_var_address(status, "x0", dest);
	}
	emit_asm(status, `bl _${helper_name}\n`);
}
