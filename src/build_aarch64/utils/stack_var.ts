import type BuildStatus from "../../build_c/BuildStatus.ts";
import aarch64_size from "./aarch64_size.ts";
import { emit_asm } from "./code_buffer.ts";

export function allocate_stack_space(status: BuildStatus, size: number, alignment = 8): number {
	if (!status.stack_size) status.stack_size = 0;
	const aligned_size = Math.ceil(status.stack_size / alignment) * alignment;
	status.stack_size = aligned_size + size;
	return aligned_size;
}

export function get_stack_offset(status: BuildStatus, name: string): number | undefined {
	return status.stack_offsets?.get(name);
}

/**
 * Load a stack slot into a promoted (callee-saved) register with the slot's
 * width. A sub-word slot (bool/char/int8 = strb, int16 = strh, int32 = str w)
 * must be loaded with the matching zero-extending ldrb/ldrh/ldr w — a
 * full-width `ldr` picks up dirty stack bytes above the slot and a bool can
 * read as true regardless of its stored value.
 */
export function emit_promoted_load(
	status: BuildStatus,
	reg: string,
	offset: number,
	type_name: string,
) {
	const size = aarch64_size(type_name);
	if (size === 1) {
		emit_asm(status, `ldrb ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
	} else if (size === 2) {
		emit_asm(status, `ldrh ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
	} else if (size === 4) {
		emit_asm(status, `ldr ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
	} else {
		emit_asm(status, `ldr ${reg}, [x29, #${offset}]\n`);
	}
}

/**
 * Write a promoted (callee-saved) register back to its stack slot with the
 * slot's width. A full-width `str` into a sub-word slot clobbers the adjacent
 * stack bytes — whatever variable lives there gets corrupted.
 */
export function emit_promoted_store(
	status: BuildStatus,
	reg: string,
	offset: number,
	type_name: string,
) {
	const size = aarch64_size(type_name);
	if (size === 1) {
		emit_asm(status, `strb ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
	} else if (size === 2) {
		emit_asm(status, `strh ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
	} else if (size === 4) {
		emit_asm(status, `str ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
	} else {
		emit_asm(status, `str ${reg}, [x29, #${offset}]\n`);
	}
}

export function is_local_ref_var(name: string, status: BuildStatus): boolean {
	return !!status.function_ref_params?.has(name) && !status.function_param_regs?.has(name);
}

export function emit_var_address(status: BuildStatus, reg: string, name: string) {
	// A captured name inside a capturing lambda (CLOSURE.md Phase 2) lives in
	// the heap env, not this frame — its address is `env + field offset`. Must
	// come first: `stack_offsets` doesn't know the name, so the global/data
	// fallback below would emit `adr reg, name` for a stack local.
	if (status.closure_env_offsets?.has(name) && status.closure_env_slot !== undefined) {
		emit_asm(status, `ldr ${reg}, [x29, #${status.closure_env_slot}]\n`);
		const off = status.closure_env_offsets.get(name)!;
		if (off !== 0) emit_asm(status, `add ${reg}, ${reg}, #${off}\n`);
		return;
	}
	const alloc_reg = status.register_allocations?.get(name);
	if (alloc_reg) {
		// Variable is in a register - spill it to stack so address is valid.
		// The spill must use the slot's width: a full-width `str` into a
		// sub-word slot (bool/char/int8/int16/int32) clobbers the adjacent
		// stack bytes.
		const offset = status.stack_offsets?.get(name);
		if (offset !== undefined) {
			const decl = status.scoped_declarations.find((d) => d.name === name);
			const type_name = decl?.type?.name || status.variable_types?.get(name)?.name || "";
			if (type_name) {
				emit_promoted_store(status, alloc_reg, offset, type_name);
			} else {
				emit_asm(status, `str ${alloc_reg}, [x29, #${offset}]\n`);
			}
		}
	}
	const offset = status.stack_offsets?.get(name);
	if (offset !== undefined) {
		if (status.function_struct_param_slots?.has(name)) {
			// A spilled struct param's slot holds the POINTER to the caller's
			// struct (by-address convention) — the "address of the variable" is
			// the slot's VALUE, not the slot's address.
			emit_asm(status, `ldr ${reg}, [x29, #${offset}]\n`);
		} else {
			emit_asm(status, `add ${reg}, x29, #${offset}\n`);
		}
	} else {
		const param_reg = status.function_param_regs?.get(name);
		if (param_reg) {
			// Variable is in a callee-saved register — mv it to the target reg
			emit_asm(status, `mov ${reg}, ${param_reg}\n`);
		} else {
			emit_asm(status, `adr ${reg}, ${name}\n`);
		}
	}
}

export function emit_deref_var_address(status: BuildStatus, reg: string, name: string) {
	emit_var_address(status, reg, name);
	if (is_local_ref_var(name, status)) {
		emit_asm(status, `ldr ${reg}, [${reg}]\n`);
	}
}

export function emit_var_load(status: BuildStatus, reg: string, name: string, size: number) {
	if (name === "null") {
		emit_asm(status, `mov ${reg}, #0\n`);
		return;
	}
	// A captured name lives in the closure env, not this frame
	// (CLOSURE.md). Load the env pointer, then the field. For a fat
	// string (16 bytes) read the len half first and overwrite the base with
	// the ptr half.
	if (status.closure_env_offsets?.has(name) && status.closure_env_slot !== undefined) {
		const off = status.closure_env_offsets.get(name)!;
		emit_asm(status, `ldr ${reg}, [x29, #${status.closure_env_slot}]\n`);
		if (size === 16 && reg.startsWith("x")) {
			const n = parseInt(reg.substring(1), 10);
			emit_asm(status, `ldr x${n + 1}, [${reg}, #${off + 8}]\n`);
			emit_asm(status, `ldr ${reg}, [${reg}, #${off}]\n`);
		} else if (size === 1) {
			emit_asm(status, `ldrb ${reg.replace("x", "w")}, [${reg}, #${off}]\n`);
		} else if (size === 2) {
			emit_asm(status, `ldrh ${reg.replace("x", "w")}, [${reg}, #${off}]\n`);
		} else if (size === 4) {
			emit_asm(status, `ldr ${reg.replace("x", "w")}, [${reg}, #${off}]\n`);
		} else {
			emit_asm(status, `ldr ${reg}, [${reg}, #${off}]\n`);
		}
		return;
	}
	const alloc_reg = status.register_allocations?.get(name);
	if (alloc_reg) {
		if (alloc_reg.startsWith("d") && reg.startsWith("d")) {
			if (reg !== alloc_reg) {
				emit_asm(status, `fmov ${reg}, ${alloc_reg}\n`);
			}
		} else if (alloc_reg.startsWith("d")) {
			emit_asm(status, `fmov ${reg}, ${alloc_reg}\n`);
		} else if (reg !== alloc_reg) {
			emit_asm(status, `mov ${reg}, ${alloc_reg}\n`);
		}
		return;
	}
	const offset = status.stack_offsets?.get(name);
	if (offset !== undefined) {
		// Fat string slot (16 bytes): mv the (ptr, len) pair. Only the
		// plain base-register form is supported (x-registers). ldp/stp
		// simm7-scaled range tops out at +504 — split beyond it.
		if (size === 16 && reg.startsWith("x")) {
			const n = parseInt(reg.substring(1), 10);
			if (offset + 8 > 504) {
				emit_asm(status, `ldr ${reg}, [x29, #${offset}]\n`);
				emit_asm(status, `ldr x${n + 1}, [x29, #${offset + 8}]\n`);
			} else {
				emit_asm(status, `ldp ${reg}, x${n + 1}, [x29, #${offset}]\n`);
			}
			return;
		}
		if (size === 1) {
			emit_asm(status, `ldrb ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
		} else if (size === 2) {
			emit_asm(status, `ldrh ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
		} else if (size === 4) {
			emit_asm(status, `ldr ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
		} else {
			emit_asm(status, `ldr ${reg}, [x29, #${offset}]\n`);
		}
	} else {
		const param_reg = status.function_param_regs?.get(name);
		if (param_reg) {
			if (reg !== param_reg) {
				emit_asm(status, `mov ${reg}, ${param_reg}\n`);
			}
		} else {
			emit_asm(status, `adr ${reg}, ${name}\n`);
			if (size === 1) {
				emit_asm(status, `ldrb ${reg.replace("x", "w")}, [${reg}]\n`);
			} else if (size === 2) {
				emit_asm(status, `ldrh ${reg.replace("x", "w")}, [${reg}]\n`);
			} else if (size === 4) {
				emit_asm(status, `ldr ${reg.replace("x", "w")}, [${reg}]\n`);
			} else {
				emit_asm(status, `ldr ${reg}, [${reg}]\n`);
			}
		}
	}
}

export function emit_var_store(status: BuildStatus, reg: string, name: string, size: number) {
	// A captured name lives in the closure env (CLOSURE.md): store
	// into its field. Use x9 as the env base (callers treat x0 as the value).
	if (status.closure_env_offsets?.has(name) && status.closure_env_slot !== undefined) {
		const off = status.closure_env_offsets.get(name)!;
		emit_asm(status, `ldr x9, [x29, #${status.closure_env_slot}]\n`);
		if (size === 16 && reg.startsWith("x")) {
			const n = parseInt(reg.substring(1), 10);
			emit_asm(status, `str ${reg}, [x9, #${off}]\n`);
			emit_asm(status, `str x${n + 1}, [x9, #${off + 8}]\n`);
		} else if (size === 1) {
			emit_asm(status, `strb ${reg.replace("x", "w")}, [x9, #${off}]\n`);
		} else if (size === 2) {
			emit_asm(status, `strh ${reg.replace("x", "w")}, [x9, #${off}]\n`);
		} else if (size === 4) {
			emit_asm(status, `str ${reg.replace("x", "w")}, [x9, #${off}]\n`);
		} else {
			emit_asm(status, `str ${reg}, [x9, #${off}]\n`);
		}
		return;
	}
	const alloc_reg = status.register_allocations?.get(name);
	if (alloc_reg) {
		if (alloc_reg.startsWith("d") && reg.startsWith("d")) {
			if (reg !== alloc_reg) {
				emit_asm(status, `fmov ${alloc_reg}, ${reg}\n`);
			}
		} else if (alloc_reg.startsWith("d")) {
			emit_asm(status, `fmov ${alloc_reg}, ${reg}\n`);
		} else if (reg !== alloc_reg) {
			emit_asm(status, `mov ${alloc_reg}, ${reg}\n`);
		}
		return;
	}
	const offset = status.stack_offsets?.get(name);
	if (offset !== undefined) {
		// Fat string slot (16 bytes): store the (ptr, len) pair. Split
		// beyond the ldp/stp +504 range.
		if (size === 16 && reg.startsWith("x")) {
			const n = parseInt(reg.substring(1), 10);
			if (offset + 8 > 504) {
				emit_asm(status, `str ${reg}, [x29, #${offset}]\n`);
				emit_asm(status, `str x${n + 1}, [x29, #${offset + 8}]\n`);
			} else {
				emit_asm(status, `stp ${reg}, x${n + 1}, [x29, #${offset}]\n`);
			}
			return;
		}
		if (size === 1) {
			emit_asm(status, `strb ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
		} else if (size === 2) {
			emit_asm(status, `strh ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
		} else if (size === 4) {
			emit_asm(status, `str ${reg.replace("x", "w")}, [x29, #${offset}]\n`);
		} else {
			emit_asm(status, `str ${reg}, [x29, #${offset}]\n`);
		}
	} else {
		const param_reg = status.function_param_regs?.get(name);
		if (param_reg) {
			emit_asm(status, `mov ${param_reg}, ${reg}\n`);
		} else {
			if ((size === 16 || status.string_globals?.has(name)) && /^x\d+$/.test(reg)) {
				// A module-scope string global: store the fat pair.
				const n = parseInt(reg.substring(1), 10);
				emit_asm(status, `adr x9, ${name}\n`);
				emit_asm(status, `stp ${reg}, x${n + 1}, [x9]\n`);
				return;
			}
			emit_asm(status, `adr x1, ${name}\n`);
			if (size === 1) {
				emit_asm(status, `strb ${reg.replace("x", "w")}, [x1]\n`);
			} else if (size === 2) {
				emit_asm(status, `strh ${reg.replace("x", "w")}, [x1]\n`);
			} else if (size === 4) {
				emit_asm(status, `str ${reg.replace("x", "w")}, [x1]\n`);
			} else {
				emit_asm(status, `str ${reg}, [x1]\n`);
			}
		}
	}
}

/**
 * Save the fat (x0, x1) return pair at [x29, #offset]. The stp/ldp simm7
 * scaled range tops out at +504 — split into the 12-bit-scaled str/ldr
 * halves beyond it.
 */
export function emit_return_pair_save(status: BuildStatus, offset: number) {
	if (offset + 8 > 504) {
		emit_asm(status, `str x0, [x29, #${offset}]\n`);
		emit_asm(status, `str x1, [x29, #${offset + 8}]\n`);
		return;
	}
	emit_asm(status, `stp x0, x1, [x29, #${offset}]\n`);
}

/** Restore the fat (x0, x1) return pair from [x29, #offset]. */
export function emit_return_pair_restore(status: BuildStatus, offset: number) {
	if (offset + 8 > 504) {
		emit_asm(status, `ldr x0, [x29, #${offset}]\n`);
		emit_asm(status, `ldr x1, [x29, #${offset + 8}]\n`);
		return;
	}
	emit_asm(status, `ldp x0, x1, [x29, #${offset}]\n`);
}
