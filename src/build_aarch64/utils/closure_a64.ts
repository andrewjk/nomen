import type BuildStatus from "../../build_c/BuildStatus.ts";
import { struct_needs_destroy } from "../../build_common/destroy_analysis.ts";
import emission_label from "../../build_common/emission_label.ts";
import { is_nullable_scalar_type } from "../../build_common/nullable_scalar.ts";
import { structs_named } from "../../build_common/structs_named.ts";
import type BaseNode from "../../nodes/BaseNode.ts";
import type FunctionNode from "../../nodes/FunctionNode.ts";
import { emit_free } from "./audit.ts";
import { emit_asm } from "./code_buffer.ts";
import { get_struct_size } from "./struct_layout.ts";

/**
 * Closure descriptor ABI for the aarch64 backend (CLOSURE.md). A
 * func-typed VALUE is a pointer to a 24-byte descriptor { code, env, owned }
 * embedded in the text stream as data (like string literals). `code` always
 * has the closure ABI (`code(env, args...)` — env in x0): lambdas are
 * emitted with the hidden env slot directly; a named function used as a
 * value gets an auto-generated register-shuffling thunk that tail-calls the
 * unchanged original.
 *
 * Signatures stay one word everywhere; only indirect calls grow the env.
 */

/**
 * Emit the adrp+add sequence that materializes a descriptor's ADDRESS into
 * `reg`. Descriptors live in __DATA (see below), so a plain `adr` cannot
 * reach them.
 */
export function emit_descriptor_address(
	status: BuildStatus,
	reg: string,
	descriptor: string,
): void {
	emit_asm(status, `adrp ${reg}, ${descriptor}@PAGE\n`);
	emit_asm(status, `add ${reg}, ${reg}, ${descriptor}@PAGEOFF\n`);
}

/** Byte size of one capture's env field: 16-byte fat strings, the struct's
 *  own size for value structs (Phase 2c), 8 for scalars — 8-byte aligned. */
export function capture_size_a64(
	cap: { type: { name: string; is_view?: boolean; is_array?: boolean } },
	status: BuildStatus,
): number {
	if (cap.type.name === "string" && !cap.type.is_view && !cap.type.is_array) return 16;
	const elem = structs_named(status.structs, cap.type.name).find((s) => !s.is_simple_type);
	if (elem && !elem.is_class) {
		return Math.ceil(get_struct_size(cap.type.name, status) / 8) * 8;
	}
	return 8;
}

/** Env layout for a capturing lambda: name → byte offset, and total size. */
export function closure_env_layout_a64(
	func: FunctionNode,
	status: BuildStatus,
): {
	offsets: Map<string, number>;
	size: number;
} {
	const offsets = new Map<string, number>();
	let off = 0;
	for (const cap of func.captures ?? []) {
		offsets.set(cap.name, off);
		off += capture_size_a64(cap, status);
	}
	return { offsets, size: off };
}

/**
 * Emit (once) the asm env destructor for a capturing lambda whose env owns
 * heap values. Phase 2b: captured strings are strdup'd in. Phase 2c part 2:
 * mv value structs, classes and func descriptors are MOVED in, so the
 * destructor destroys/reclaims them (the moved-in value is owned here).
 * Returns the destructor label, or undefined when the env owns nothing.
 */
export function emit_env_free_a64(func: FunctionNode, status: BuildStatus): string | undefined {
	const owned = (func.captures ?? []).some((c) => {
		if (c.type.name === "string" && !c.type.is_view && !c.type.is_array) return true;
		if (c.type.name === "func") return true;
		if (status.traits.find((t) => t.name === c.type.name)) return true;
		const elem = structs_named(status.structs, c.type.name).at(0);
		if (!elem || elem.is_simple_type) return false;
		if (elem.is_class) return true;
		return !!c.is_move; // mv value structs are destroyed; copies just free
	});
	if (!owned) return undefined;
	const label = `_nomen_env_free_${emission_label(func)}`;
	if (!status.closure_descriptors) status.closure_descriptors = new Map();
	const guard = `env_free:${label}`;
	if (status.closure_descriptors.has(guard)) return label;
	status.closure_descriptors.set(guard, label);
	const { offsets } = closure_env_layout_a64(func, status);
	const free_call = status.audit ? `bl _nomen_free_wrap\n` : `bl _free\n`;
	let body = `.p2align 2\n${label}:\nstp x29, x30, [sp, #-16]!\nstp x19, x20, [sp, #-16]!\nmov x19, x0\n`;
	for (const cap of func.captures ?? []) {
		const off = offsets.get(cap.name)!;
		const kind = (() => {
			if (cap.type.name === "string" && !cap.type.is_view && !cap.type.is_array) return "string";
			if (cap.type.name === "func") return "func";
			if (status.traits.find((t) => t.name === cap.type.name)) return "trait";
			const elem = structs_named(status.structs, cap.type.name).at(0);
			if (elem?.is_class) return "class";
			if (elem && !elem.is_simple_type) return "struct";
			return "scalar";
		})();
		if (kind === "string") {
			body += `ldr x0, [x19, #${off}]\n${free_call}`;
			continue;
		}
		if (kind === "func") {
			const skip = `.Lenv_skip_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			const no_destroy = `.Lenv_nodestroy_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			body += `ldr x0, [x19, #${off}]\n`;
			body += `cbz x0, ${skip}\n`;
			body += `ldr w9, [x0, #16]\n`;
			body += `cbz w9, ${skip}\n`;
			body += `ldr x10, [x0, #24]\n`;
			body += `cbz x10, ${no_destroy}\n`;
			body += `ldr x0, [x0, #8]\n`;
			body += `blr x10\n`;
			body += `${no_destroy}:\n`;
			body += `ldr x9, [x19, #${off}]\n`;
			body += `ldr x0, [x9, #8]\n`;
			body += free_call;
			body += `ldr x0, [x19, #${off}]\n`;
			body += free_call;
			body += `${skip}:\n`;
			continue;
		}
		if (kind === "class") {
			const skip = `.Lenv_skip_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			body += `ldr x0, [x19, #${off}]\n`;
			body += `cbz x0, ${skip}\n`;
			body += `bl ${cap.type.name}_destroy\n`;
			body += `ldr x0, [x19, #${off}]\n`;
			body += free_call;
			body += `${skip}:\n`;
			continue;
		}
		if (kind === "trait") {
			// Dispatch through the trait's vtable destroy shim (the concrete
			// instance type may vary), then free the instance.
			const skip = `.Lenv_skip_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
			body += `ldr x0, [x19, #${off}]\n`;
			body += `cbz x0, ${skip}\n`;
			body += `bl ${cap.type.name}_destroy\n`;
			body += `ldr x0, [x19, #${off}]\n`;
			body += free_call;
			body += `${skip}:\n`;
			continue;
		}
		if (kind === "struct" && cap.is_move) {
			const elem = structs_named(status.structs, cap.type.name).find((s) => !s.is_simple_type);
			if (elem && struct_needs_destroy(elem, status)) {
				body += `add x0, x19, #${off}\n`;
				body += `bl ${cap.type.name}_destroy\n`;
			}
			continue;
		}
	}
	body += `ldp x19, x20, [sp], #16\nldp x29, x30, [sp], #16\nret\n\n`;
	status.closure_definitions = (status.closure_definitions ?? "") + body;
	return label;
}

const DATA_SECTION_OPEN = `.section __DATA,__data\n`;
const TEXT_SECTION_RESTORE = `.text\n`;

/**
 * Emit (once per target per TU) the thunk + descriptor data for a named
 * function used as a func VALUE, and return the descriptor LABEL (adr-able).
 *
 * The thunk receives `(env, args...)` and shifts every argument slot down by
 * one (pair-aware: slot-by-slot ascending is a forward memmove), then
 * tail-calls the target (`b target` — LR still points at the thunk's
 * caller). The sret register (x8) passes through untouched.
 */
export function materialize_func_value_a64(func: FunctionNode, status: BuildStatus): string {
	if (!status.closure_descriptors) status.closure_descriptors = new Map();
	// NOTE: aarch64 function labels are the bare emission label (no
	// c_function_name mangling — build_function_node emits `${label_name}:`
	// directly), so the thunk's branch target uses the same form.
	const target = emission_label(func);
	const existing = status.closure_descriptors.get(target);
	if (existing) return existing;

	const thunk = `_nomen_closure_thunk_${target}`;
	const descriptor = `_nomen_closure_desc_${target}`;

	// Count the argument slots the thunk receives (env + visible params;
	// string/view pairs ride two slots; variadic packs a (ptr, len) pair).
	let slots = 1; // env
	for (const p of func.params ?? []) {
		if (p.is_self_param) continue;
		if (p.is_variadic) {
			slots += 2;
			continue;
		}
		if (p.type.is_array) {
			slots += 1;
			continue;
		}
		// (A nullable scalar rides a (value, flag) pair.)
		if (
			p.type.is_view ||
			p.type.name === "string" ||
			(!p.is_ref && !p.type.is_ref && is_nullable_scalar_type(p.type, status))
		) {
			slots += 2;
			continue;
		}
		slots += 1;
	}

	const lines: string[] = [];
	lines.push(`.p2align 2`);
	lines.push(`${thunk}:`);
	// A named function used as a FUNC VALUE is only ever called indirectly
	// (through this thunk's descriptor), and the call site cannot know the
	// callee's string-return classification — so a borrow-returning function's
	// result must be normalized to an OWNED copy here, or the indirect caller
	// (which unconditionally frees every func-value string result) would free
	// a borrow. Direct calls to the original symbol are unaffected (they keep
	// the borrow and never free it). Closures normalize in build_return_node.
	const normalizes_borrow_return =
		func.return_type?.name === "string" &&
		!func.return_type?.is_view &&
		!func.return_type?.is_array &&
		!func.returns_move &&
		func.returns_string_borrow !== false &&
		!(
			status.heap_returning_functions?.has(target) ||
			(status.heap_returning_functions?.has(func.name ?? "") ?? false)
		);
	// Map the closure ABI (env in x0, visible slot v at x(v+1) for v<7, else on
	// the stack at [sp0+(v-7)*8]) onto the plain ABI the target expects (visible
	// slot v at x(v) for v<8, else at [sp+(v-8)*8]). `slots` includes the env,
	// so there are V = slots-1 visible slots.
	const V = slots - 1;
	// When normalizing, the tail `b` becomes a `bl` (the pair must be dup'd
	// after it returns), which clobbers x30 and needs a frame. The saved frame
	// lives at [sp] — where the target's OUTGOING stack args must also sit — so
	// the thunk first carves a dedicated `dest_area` for those, BELOW the frame:
	//   [sp .. sp+dest_area)          target stack args (dest v>=8)
	//   [sp+dest_area .. +16)         saved {x29, x30}
	//   [sp+dest_area+16 .. )         incoming stack args (frame_pad)
	// A tail-call thunk (no normalization) has no frame, so dest args land at
	// [sp] directly and frame_pad is 0.
	const dest_stack_slots = Math.max(0, V - 8);
	const dest_area = normalizes_borrow_return ? Math.ceil((dest_stack_slots * 8) / 16) * 16 : 0;
	const frame_pad = normalizes_borrow_return ? dest_area + 16 : 0;
	if (normalizes_borrow_return) {
		lines.push(`stp x29, x30, [sp, #-16]!`);
		if (dest_area > 0) lines.push(`sub sp, sp, #${dest_area}`);
	}
	// Register shift: dest v<7 <- incoming v<7 in x(v+1) (ascending = forward).
	const reg_moves = Math.min(V, 7);
	for (let s = 0; s < reg_moves; s++) {
		lines.push(`mov x${s}, x${s + 1}`);
	}
	// Incoming visible slot 7 (the 8th) is on the stack -> dest register x7.
	// Load it BEFORE the stack shift below overwrites the destination slot.
	if (V >= 8) {
		lines.push(`ldr x7, [sp, #${frame_pad}]`);
	}
	// Stack shift: dest v>=8 at [sp+(v-8)*8] <- incoming v+1 at
	// [sp0+(v-7)*8] = [sp+frame_pad+(v-8)*8].
	for (let k = 0; k < V - 8; k++) {
		lines.push(`ldr x9, [sp, #${frame_pad + (k + 1) * 8}]`);
		lines.push(`str x9, [sp, #${k * 8}]`);
	}
	if (normalizes_borrow_return) {
		// `bl` so the (ptr, len) pair can be duplicated: the len half rides x1
		// across the strdup call, which only consumes the ptr in x0.
		// Length-based copy (strings may hold NUL bytes) — see emit_strdup.
		lines.push(`bl ${target}`);
		const skip = `.Lthunk_dup_null_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		lines.push(`cbz x0, ${skip}`);
		lines.push(`stp x0, x1, [sp, #-16]!`);
		lines.push(`add x0, x1, #1`);
		lines.push(status.audit ? `bl _nomen_malloc_wrap` : `bl _nomen_string_malloc`);
		lines.push(`ldp x1, x2, [sp]`);
		lines.push(`bl _memcpy // str_copy`);
		lines.push(`ldr x1, [sp, #8]`);
		lines.push(`strb wzr, [x0, x1]`);
		lines.push(`add sp, sp, #16`);
		lines.push(`${skip}:`);
		if (dest_area > 0) lines.push(`add sp, sp, #${dest_area}`);
		lines.push(`ldp x29, x30, [sp], #16`);
		lines.push(`ret`);
	} else {
		// Deliberately a bare `b` (not `bl`+`ret`): it preserves the incoming
		// x30 (the target's own epilogue returns straight to the thunk's
		// caller) and never moves sp — a frame here would shift the stack slots
		// the shift below just laid out. In split user builds the target may
		// live in the precompiled system object (an external symbol); the asm
		// validator accepts undefined branch targets for that emit_mode.
		lines.push(`b ${target}`);
	}
	lines.push(``);
	status.closure_definitions = (status.closure_definitions ?? "") + lines.join("\n") + "\n";

	// The descriptor is a plain function-pointer TABLE in __DATA (data→text
	// relocations are legal; text→text are NOT on arm64 Mach-O — which rules
	// out embedding the pointer in the text stream). Each flush wraps the
	// data in section switches and returns to __TEXT.
	status.closure_definitions =
		(status.closure_definitions ?? "") +
		DATA_SECTION_OPEN +
		`.p2align 3\n${descriptor}:\n\t.quad ${thunk}\n\t.quad 0\n\t.quad 0\n\t.quad 0\n` +
		TEXT_SECTION_RESTORE;

	status.closure_descriptors.set(target, descriptor);
	return descriptor;
}

/**
 * Emit (once per lambda per TU) the static descriptor for a capture-free
 * lambda and return the descriptor LABEL. The lambda itself has the closure
 * ABI (hidden env slot), so the descriptor points straight at it.
 */
export function materialize_lambda_descriptor_a64(func: FunctionNode, status: BuildStatus): string {
	if (!status.closure_descriptors) status.closure_descriptors = new Map();
	const code = emission_label(func);
	const existing = status.closure_descriptors.get(code);
	if (existing) return existing;
	const descriptor = `_nomen_closure_desc_${code}`;
	status.closure_definitions =
		(status.closure_definitions ?? "") +
		DATA_SECTION_OPEN +
		`.p2align 3\n${descriptor}:\n\t.quad ${code}\n\t.quad 0\n\t.quad 0\n\t.quad 0\n` +
		TEXT_SECTION_RESTORE;
	status.closure_descriptors.set(code, descriptor);
	return descriptor;
}

/**
 * Reclaim one-shot heap descriptors for INLINE capturing lambda arguments
 * after the call that borrowed them has returned (CLOSURE.md). Each element
 * of `slots` is an x29-relative frame slot holding a descriptor pointer:
 * the uniform free-if-owned arm runs per slot (a capturing closure has
 * owned = 1; a capture-free one points at a static descriptor and is never
 * freed). x0 AND x1 — the call's return value (a fat string returns the
 * (ptr, len) pair) — are preserved across the whole sequence; x9/x10 are
 * caller-saved scratch.
 */
export const frame_closures_a64 = new WeakSet<FunctionNode>();

/**
 * Mark an inline capturing lambda argument whose call site disposes of it
 * after the call (emit_dispose_lambda_args_a64): its closure is built in the
 * caller's frame, not on the heap (build_node's capturing closure path).
 */
export function mark_frame_closure_a64(node: BaseNode): void {
	if (node.node_type === "func") frame_closures_a64.add(node as FunctionNode);
}

export function emit_dispose_lambda_args_a64(status: BuildStatus, slots: number[]): void {
	if (slots.length === 0) return;
	emit_asm(status, `stp x0, x1, [sp, #-16]!\n`);
	for (const slot of slots) {
		const skip = `.Llambda_arg_done_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		const no_destroy = `.Llambda_arg_nodestroy_${(status.label_counter = (status.label_counter ?? 0) + 1)}`;
		// A frame closure (owned = 0, built in this frame) still runs its
		// env destructor; a static descriptor has none. Only an owned
		// (heap) closure is freed.
		emit_asm(status, `ldr x0, [x29, #${slot}]\n`);
		emit_asm(status, `cbz x0, ${skip}\n`);
		// Park the descriptor across the destructor call (it clobbers x9/x10).
		emit_asm(status, `str x0, [sp, #-16]!\n`);
		emit_asm(status, `ldr x10, [x0, #24]\n`);
		emit_asm(status, `cbz x10, ${no_destroy}\n`);
		emit_asm(status, `ldr x0, [x0, #8]\n`);
		emit_asm(status, `blr x10\n`);
		emit_asm(status, `${no_destroy}:\n`);
		emit_asm(status, `ldr x9, [sp]\n`);
		emit_asm(status, `ldr w10, [x9, #16]\n`);
		emit_asm(status, `cbz w10, ${skip}_pop\n`);
		emit_asm(status, `ldr x0, [x9, #8]\n`);
		emit_free(status);
		emit_asm(status, `ldr x0, [sp], #16\n`);
		emit_free(status);
		emit_asm(status, `b ${skip}\n`);
		emit_asm(status, `${skip}_pop:\n`);
		emit_asm(status, `add sp, sp, #16\n`);
		emit_asm(status, `${skip}:\n`);
	}
	emit_asm(status, `ldp x0, x1, [sp], #16\n`);
}
