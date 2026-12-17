import type BuildStatus from "../build_c/BuildStatus.ts";
import emission_label from "../build_common/emission_label.ts";
import { is_overloaded, mangled_label } from "../check/utils/function_overload.ts";
import FunctionNode from "../nodes/FunctionNode.ts";
import StructNode from "../nodes/StructNode.ts";
import { register_passthrough_foreign } from "./asm_foreign_direct.ts";
import { register_foreign_arg_reads } from "./asm_liveness.ts";
import { emit_asm } from "./utils/code_buffer.ts";

/**
 * Emit an `foreign func` for the aarch64 backend: a fixed-shape adapter that
 * forwards the Nomen call ABI to the C symbol.
 *
 * Free externs keep the parse-assigned `foreign_<name>` label; method
 * externs take the normal `Struct_method` label (passed via `struct_node`)
 * — emitting the adapter under the bare C name would interpose the libc
 * symbol it wraps. The wrapped symbol itself is always the bare Nomen name.
 *
 * Incoming (Nomen ABI): scalars and floats take one register slot each
 * (floats arrive as raw bits — `fmov d0, xN`); a fat `string` takes a
 * (ptr, len) REGISTER PAIR. Outgoing (C ABI): scalars one x-register,
 * floats one d-register, strings only the thin ptr.
 *
 * Because strings consume two incoming slots but one outgoing slot, every
 * parameter's outgoing index is <= its incoming index; moving in parameter
 * ORDER (first to last) can therefore never clobber an unread incoming value.
 *
 * Float params are only supported as the SOLE parameter for now (the
 * sqrt/log shape): float32/64 argument lists would need s/d register
 * assignment per AAPCS64.
 */
export default function build_foreign(
	node: FunctionNode,
	status: BuildStatus,
	struct_node?: StructNode,
) {
	const method_label = struct_node
		? is_overloaded(struct_node, node.name)
			? mangled_label(node, struct_node.name)
			: `${struct_node.name}_${node.name.replace(/#/g, "")}`
		: undefined;
	const label = method_label ?? emission_label(node);
	const prefix = status.platform === "windows" ? "" : "_";
	// Under audit, allocator externs must route through the audit runtime's
	// wrappers so the balanced alloc/free counter sees the calls (mirrors the
	// C backend's wrap_c_allocators).
	const raw_symbol = `${prefix}${node.name.replace(/#/g, "")}`;
	const audit_wrapped =
		status.audit && status.platform !== "windows"
			? {
					free: "_nomen_free_wrap",
					malloc: "_nomen_malloc_wrap",
					calloc: "_nomen_calloc_wrap",
					realloc: "_nomen_realloc_wrap",
					strdup: "_nomen_strdup_wrap",
				}[node.name]
			: undefined;
	const symbol = audit_wrapped ?? raw_symbol;

	const float_params = node.params.filter((p) => !p.is_variadic && p.type.name.startsWith("float"));
	const use_float = float_params.length === 1 && node.params.length === 1;

	emit_asm(status, `.p2align 2\n`);
	emit_asm(status, `.globl ${label}\n`);
	emit_asm(status, `${label}:\n`);
	if (status.platform !== "windows") {
		emit_asm(status, `.globl _${label}\n`);
		emit_asm(status, `_${label} = ${label}\n`);
	}
	emit_asm(status, `stp x29, x30, [sp, #-16]!\n`);
	emit_asm(status, `mov x29, sp\n`);

	// What the wrapped symbol reads, for the asm passes' call liveness
	// (asm_leaf_param_regs.ts): a variadic one may read anything.
	if (!node.params.some((p) => p.is_variadic)) {
		const reads = use_float
			? ["d0"]
			: node.params
					.map((_p, i) => `x${i}`)
					.concat(
						node.params.some((p) => p.type.name.startsWith("float"))
							? ["d0", "d1", "d2", "d3"]
							: [],
					);
		register_foreign_arg_reads(symbol, reads);
	}

	if (use_float) {
		// (float x) -> symbol(d0); bits arrive in x0.
		emit_asm(status, `fmov d0, x0\n`);
		emit_asm(status, `bl ${symbol}\n`);
		if (node.return_type.name) {
			emit_asm(status, `fmov x0, d0\n`);
		}
	} else {
		// Compute each param's (incoming slot, outgoing slot) pair.
		const moves: { out: number; in: number }[] = [];
		let in_slot = 0;
		let out_slot = 0;
		for (const param of node.params) {
			const is_string = param.type.name === "string";
			moves.push({ out: out_slot, in: in_slot });
			if (is_string) {
				in_slot += 2;
			} else {
				in_slot += 1;
			}
			out_slot += 1;
		}
		// First to last: each outgoing slot is at or below its incoming one
		// and incoming slots only increase, so a move never overwrites a
		// register a later move still reads. (Last to first did: for
		// `(string, string, int)` the int's `mov x2, x4` clobbered the
		// second string's pointer before `mov x1, x2` read it.)
		for (let i = 0; i < moves.length; i++) {
			const { out, in: inc } = moves[i];
			if (out !== inc) {
				emit_asm(status, `mov x${out}, x${inc}\n`);
			}
		}
		emit_asm(status, `bl ${symbol}\n`);

		// A bare forward — no argument moves, no stack fixup, nothing on
		// the stack; a narrow result's extension is folded into each direct
		// call site (asm_foreign_direct.ts). Callers may call the symbol
		// directly unless the result needs a string/float fixup.
		const narrow_extend = NARROW_RETURN_EXTEND[node.return_type.name];
		if (
			moves.every((m) => m.out === m.in) &&
			!node.params.some((p) => p.is_variadic || p.type.name.startsWith("float")) &&
			node.return_type.name !== "string" &&
			!node.return_type.name.startsWith("float")
		) {
			register_passthrough_foreign(label, symbol, narrow_extend);
		}

		if (node.return_type.name === "string") {
			// The caller owns (and frees) a string result. `mv out string`
			// hands over a heap string the symbol allocated; a plain
			// `out string` is the symbol's own memory (getenv), so copy it.
			// A NULL result reads as "" (copied, so it is owned too).
			const nonnull = `.Lnm_foreign_${label}_nonnull`;
			const dup =
				status.audit && status.platform !== "windows" ? "_nomen_strdup_wrap" : `${prefix}strdup`;
			emit_asm(status, `cbnz x0, ${nonnull}\n`);
			emit_asm(status, `adr x0, ${foreign_nul_label(label)}\n`);
			if (!node.foreign_copies_return) emit_asm(status, `bl ${dup}\n`);
			emit_asm(status, `${nonnull}:\n`);
			if (node.foreign_copies_return) emit_asm(status, `bl ${dup}\n`);
			// Wrap the returned char* into the fat (ptr, len) pair: x0 = ptr.
			// strlen clobbers x0 and x30, so spill the pointer and the
			// adapter-internal return address first.
			emit_asm(status, `stp x0, x30, [sp, #-16]!\n`);
			emit_asm(status, `bl ${prefix}strlen\n`);
			emit_asm(status, `mov x1, x0\n`);
			emit_asm(status, `ldp x0, x30, [sp], #16\n`);
		} else if (node.return_type.name.startsWith("float")) {
			// A float-returning foreign returns d0 — mv the bits back to x0.
			emit_asm(status, `fmov x0, d0\n`);
		}
		// A narrow integer result (a C `int` as `out int32`) defines only its
		// low bits: AAPCS64 leaves the rest of x0 unspecified, and Nomen reads
		// the whole register, so extend it. Direct call sites get the same
		// instruction through register_passthrough_foreign's extend fold; this
		// adapter copy serves indirect/address-taken uses.
		if (narrow_extend) emit_asm(status, `${narrow_extend}\n`);
	}

	emit_asm(status, `ldp x29, x30, [sp], #16\n`);
	emit_asm(status, `ret\n`);
	if (!use_float && node.return_type.name === "string") {
		emit_asm(status, `${foreign_nul_label(label)}:\n.byte 0\n.p2align 2\n`);
	}
	emit_asm(status, `\n`);
}

/** The instruction that widens each narrow integer result to all of x0. */
const NARROW_RETURN_EXTEND: Record<string, string> = {
	int32: "sxtw x0, w0",
	int16: "sxth x0, w0",
	int8: "sxtb x0, w0",
	uint32: "mov w0, w0",
	uint16: "and w0, w0, #0xffff",
	uint8: "and w0, w0, #0xff",
	bool: "and w0, w0, #0xff",
};

/** The empty C string a NULL foreign string result reads as. */
function foreign_nul_label(label: string): string {
	return `.Lnm_foreign_${label}_nul`;
}
