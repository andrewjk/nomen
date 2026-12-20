import { analyze_cfg, function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import type { AsmInstruction } from "./asm_ir.ts";
import { with_call_reads } from "./asm_leaf_param_regs.ts";
import { exact_defs, MASK_WORDS, mask_or, transfer_mask, xw_live } from "./asm_liveness.ts";
import { is_fact_line, unread_at_return } from "./param_fields.ts";

/**
 * A last sweep for instructions nothing reads.
 *
 * The folding passes leave their inputs behind: `mov x3, #8` after its
 * `mul` became a shifted address, `mov w2, w15` after its compare read w15
 * directly, an `add x0, x7, #104` whose loads now name x7. The earlier
 * dead-move passes only take register copies, and several folds run after
 * them.
 *
 * Deletes an instruction that only computes a value (register arithmetic,
 * moves, address formation, plain loads) into x0–x17 when exact liveness
 * says no path reads it. Flag-setting ops, stores, calls, branches and
 * writeback addresses stay. Callee-saved registers stay too: the liveness
 * model doesn't count their restore as a use of the caller's value.
 *
 * Kill-switch: `set_late_dce_enabled(false)`.
 */

let late_dce_on = true;

export function late_dce_enabled(): boolean {
	return late_dce_on;
}

export function set_late_dce_enabled(enabled: boolean): void {
	late_dce_on = enabled;
}

const PURE = new Set(
	(
		"mov movz movn movk mvn neg add sub and orr eor bic lsl lsr asr ror mul madd msub smulh umulh " +
		"sdiv udiv ubfx sbfx ubfiz sbfiz sxtb sxth sxtw uxtb uxth uxtw cset csel cinc csinc csinv csneg " +
		"clz rbit rev adr adrp ldr ldur ldrb ldrh ldrsb ldrsh ldrsw"
	).split(" "),
);

function dead_def(instr: AsmInstruction, live: Uint32Array): boolean {
	if (!PURE.has(instr.op)) return false;
	if (instr.operands.some((o) => o.kind === "mem" && o.writeback !== undefined)) return false;
	const defs = exact_defs(instr);
	if (defs.length !== 1) return false;
	const m = /^[xw](\d+)$/.exec(defs[0]);
	return !!m && Number(m[1]) <= 17 && !xw_live(live, `x${m[1]}`);
}

/** late_dce over lines: returns `input` itself when nothing changed. */
export function late_dce_lines(input: string[]): string[] {
	const lines = late_dce_on ? with_call_reads(input, () => sweep(input)) : input;
	// The facts have no reader after this.
	return lines.some(is_fact_line) ? lines.filter((l) => !is_fact_line(l)) : lines;
}

function sweep(input: string[]): string[] {
	const drop = new Set<number>();
	for (const [start, end] of function_chunk_bounds(input)) {
		const chunk = input.slice(start, end);
		const a = analyze_cfg(chunk.join("\n"));
		if (!a) continue;
		const unread = unread_at_return(chunk);
		const live_in = a.live_in;
		// Deleting an instruction can only shrink liveness: sweep bottom-up,
		// skipping the reads of what goes, until nothing more does.
		for (let again = true; again;) {
			again = false;
			for (let bi = a.blocks.length - 1; bi >= 0; bi--) {
				const blk = a.blocks[bi];
				const live = new Uint32Array(MASK_WORDS);
				for (const s of blk.succ) mask_or(live, live_in[s]);
				for (let i = blk.end; i >= blk.start; i--) {
					if (a.kind[i] !== "instr" || drop.has(start + i)) continue;
					const instr = a.parsed[i];
					if (!instr) {
						live.fill(0xffffffff);
						continue;
					}
					if (dead_def(instr, live)) {
						drop.add(start + i);
						again = true;
						continue;
					}
					transfer_mask(instr, live, undefined, unread);
				}
				live_in[bi] = live;
			}
		}
	}
	return drop.size ? input.filter((_, i) => !drop.has(i)) : input;
}
