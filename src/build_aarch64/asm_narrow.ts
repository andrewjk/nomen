import { analyze_cfg, function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import type { AsmInstruction } from "./asm_ir.ts";
import { exact_defs, is_tail_jump, mask_or, new_mask, reads_of, xw_live } from "./asm_liveness.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * 32-bit narrowing of values whose upper half nothing reads.
 *
 * An `int32` computed through 64-bit registers carries sign-extensions and
 * full-width arithmetic whose upper bits every consumer ignores (the
 * loops kernel):
 *
 *     mov w1, w13                     sdiv w3, w16, w14
 *     sxtw x0, w16                    msub w0, w3, w14, w16
 *     sdiv w3, w0, w14          →     add w13, w13, w0
 *     msub w0, w3, w14, w0
 *     sxtw x0, w0
 *     add x0, x1, x0
 *     mov w13, w0
 *
 * A `uint32` carries a mask after every operation instead (the MD5 rounds):
 *
 *     add x12, x0, x2                 add w12, w0, w2
 *     and x12, x12, #0xFFFFFFFF       ror w0, w12, #25
 *     lsl x0, x12, #7            →    add w23, w24, w0
 *     and x1, x0, #0xFFFFFFFF
 *     lsr x0, x12, #25
 *     orr x0, x1, x0
 *     add x23, x24, x0
 *     and x23, x23, #0xFFFFFFFF
 *
 * The rewrites, each inside one basic block:
 *
 * - Unmask: `and xD, xS, #0xFFFFFFFF` is `mov wD, wS` (a w write clears the
 *   upper half), which lets the def of S narrow.
 * - Narrow: a def of xD whose every read before xD is next written is a
 *   32-bit `wD` read, and which is dead at the block's end if not written
 *   again, only needs its low half. `sxtw xD, wS` becomes `mov wD, wS`
 *   (dropped when D == S); `add/sub/mul/neg/mov/lsl #imm` take their w forms
 *   (the low 32 bits of these depend only on the operands' low 32 bits).
 *   Logical immediates stay 64-bit: their encodings differ by width.
 * - Known zero: where the source's upper half is already zero, `mov wD, wD`
 *   is dropped and `lsr`/`asr xD, xS, #n` becomes `lsr wD, wS, #n`.
 * - Forward: `mov wT, wS` whose reads of T are all w reads, with S unchanged
 *   up to them and T dead afterwards, is dropped and the reads take wS.
 * - Retarget: `op wT, …` followed by `mov wC, wT` with T dead afterwards
 *   writes wC directly.
 * - Rotate: `lsl A, S, #n` and `lsr B, S, #width-n` combined by `orr`, `eor`
 *   or `add` are `ror D, S, #width-n` (32- and 64-bit); the shifts go when
 *   nothing else reads them.
 */

const NARROW_OPS = new Set([
	"add",
	"sub",
	"mul",
	"neg",
	"mov",
	"lsl",
	"madd",
	"msub",
	"mneg",
	"and",
	"orr",
	"eor",
	"bic",
	"mvn",
]);
const LOGICAL = new Set(["and", "orr", "eor", "bic", "mvn"]);
const LOW_MASK = 0xffffffffn;
// Operand modifiers whose meaning depends on the width (or that already
// read a w register): leave those lines alone.
const EXTEND_RE = /\b(sxtw|uxtw|sxth|uxth|sxtb|uxtb|sxtx|uxtx|asr|lsr|ror)\b/;
const MASK_RE = /^and x(\d+), x(\d+), #(?:0x[fF]{8}|4294967295)$/;
// The shapes worth analyzing a function for.
const CANDIDATE_RE =
	/^\s*(sxtw x|mov w\d+, w|and x\d+, x\d+, #(0x[fF]{8}|4294967295)\b|lsr x\d+, x\d+, #|asr x\d+, x\d+, #)/;
const FIXED = new Set(["x29", "x30", "sp", "xzr"]);
const CALL_OPS = new Set(["bl", "blr", "br", "svc", "ret"]);

const strip = (t: string): string => {
	const c = t.indexOf("//");
	return (c < 0 ? t : t.slice(0, c)).trim();
};

function to_w(t: string): string {
	return t.replace(/\bx(\d+)\b/g, "w$1").replace(/\bxzr\b/g, "wzr");
}

/** The 32-bit form of `t` when its x result may be narrowed, else null. */
function narrowed(instr: AsmInstruction, t: string): string | null {
	const op = instr.op;
	if (op === "sxtw") {
		const m = /^sxtw x(\d+), w(\d+)$/.exec(t);
		if (!m) return null;
		return m[1] === m[2] ? "" : `mov w${m[1]}, w${m[2]}`;
	}
	if (!NARROW_OPS.has(op)) return null;
	if (EXTEND_RE.test(t.replace(/^\w+ /, ""))) return null;
	// Every register operand must be a GPR x register (no w mixing, no FP).
	for (const o of instr.operands) {
		if (o.kind === "reg" && (o.cls !== "gpr" || o.width !== 64)) return null;
		// Frame and stack addresses are always 64-bit.
		if (o.kind === "reg" && (o.name === "x29" || o.name === "x30" || o.name === "sp")) return null;
		if (o.kind === "mem" || o.kind === "label" || o.kind === "cond") return null;
	}
	// A logical immediate may have no 32-bit encoding.
	if (LOGICAL.has(op) && instr.operands.some((o) => o.kind === "imm")) return null;
	if (op === "mov") {
		// `mov x, #imm` narrows only when the immediate fits 32 bits as is.
		const imm = instr.operands.find((o) => o.kind === "imm");
		if (imm) return null;
	}
	if (op === "lsl") {
		const imm = instr.operands.find((o) => o.kind === "imm");
		if (!imm || imm.kind !== "imm" || imm.value >= 32n) return null;
	}
	const shift = /lsl #(\d+)$/.exec(t);
	if (shift && op !== "lsl" && Number(shift[1]) >= 32) return null;
	return to_w(t);
}

const def_reg = (instr: AsmInstruction): string | null => {
	const defs = exact_defs(instr);
	if (defs.length !== 1) return null;
	const d = defs[0];
	return /^x\d+$/.test(d) && !FIXED.has(d) ? d : null;
};

/** Whether `instr` reads register number `n` in its 64-bit form (or as an
 *  address), and whether it reads it at all. */
function read_widths(instr: AsmInstruction, n: string): { any: boolean; wide: boolean } {
	let any = false;
	let wide = false;
	for (const r of reads_of(instr)) {
		if (r === `x${n}`) {
			any = true;
			wide = true;
		} else if (r === `w${n}`) {
			any = true;
		}
	}
	return { any, wide };
}

const writes_fully = (instr: AsmInstruction, n: string): boolean => {
	if (instr.op === "movk" || instr.op === "bfi" || instr.op === "bfxil") return false;
	return exact_defs(instr).some((d) => d === `x${n}` || d === `w${n}`);
};

interface Ctx {
	lines: string[];
	parsed: (AsmInstruction | null)[];
	block_end: number;
	/** Labels defined in this function. */
	local_labels: Set<string>;
	/** live after the block's last line */
	live_out: (name: string) => boolean;
}

/** Scan the block after `i` for reads of register `n`: null when one is a
 *  64-bit read (unless `wide_ok`) or the register survives the block; else
 *  the reading lines (up to the next full write). */
function w_reads_after(ctx: Ctx, i: number, n: string, wide_ok = false): number[] | null {
	const reads: number[] = [];
	for (let j = i + 1; j <= ctx.block_end; j++) {
		const ins = ctx.parsed[j];
		if (!ins) continue;
		// Calls and returns read argument / result registers whole, without
		// naming them as operands.
		if (CALL_OPS.has(ins.op) || is_tail_jump(ins)) return null;
		// A jump out of the function (a tail call) reads its arguments.
		if (ins.op === "b" || ins.op.startsWith("b.") || ins.op === "cbz" || ins.op === "cbnz") {
			const target = ins.operands.find((o) => o.kind === "label");
			if (target && target.kind === "label" && !ctx.local_labels.has(target.name)) return null;
		}
		const r = read_widths(ins, n);
		if (r.wide && !wide_ok) return null;
		if (r.any) reads.push(j);
		if (writes_fully(ins, n)) return reads;
	}
	return ctx.live_out(`x${n}`) ? null : reads;
}

/** Whether `ins` leaves its destination's upper half zero, given the
 *  registers (by number) whose upper half is zero before it. */
function clears_upper(ins: AsmInstruction, dest: string, zero: Set<string>): boolean {
	if (dest.startsWith("w")) return true;
	const src = (k: number): boolean => {
		const o = ins.operands[k];
		return o?.kind === "reg" && /^x\d+$/.test(o.name) && zero.has(o.name.slice(1));
	};
	const small_imm = (k: number): boolean => {
		const o = ins.operands[k];
		return o?.kind === "imm" && o.value >= 0n && o.value <= LOW_MASK;
	};
	// Plain register forms only: a shifted operand can refill the upper half.
	const plain = !/,\s*(lsl|lsr|asr|ror|[su]xt[bhwx])\b/.test(strip(ins.text));
	switch (ins.op) {
		case "mov":
			return src(1) || small_imm(1);
		case "and":
			return small_imm(2) || (plain && (src(1) || src(2)));
		case "orr":
		case "eor":
			return plain && src(1) && (src(2) || small_imm(2));
		case "lsr":
			return src(1) && ins.operands[2]?.kind === "imm";
		default:
			return false;
	}
}

/** Drop or narrow what is redundant because an upper half is already zero. */
function use_known_zero(ctx: Ctx, start: number, set: (i: number, t: string) => void): void {
	const zero = new Set<string>();
	for (let i = start; i <= ctx.block_end; i++) {
		const ins = ctx.parsed[i];
		if (!ins) {
			if (strip(ctx.lines[i]) !== "") zero.clear();
			continue;
		}
		if (CALL_OPS.has(ins.op) || is_tail_jump(ins)) {
			zero.clear();
			continue;
		}
		const t = strip(ctx.lines[i]);
		const same = /^mov w(\d+), w(\d+)$/.exec(t);
		if (same && same[1] === same[2] && zero.has(same[1])) {
			set(i, "");
			continue;
		}
		// With a zero upper half the sign bit is clear: `asr` is `lsr`.
		const lsr = /^(?:lsr|asr) x(\d+), x(\d+), #(\d+)$/.exec(t);
		if (lsr && zero.has(lsr[2]) && Number(lsr[3]) < 32) {
			set(i, `lsr w${lsr[1]}, w${lsr[2]}, #${lsr[3]}`);
			zero.add(lsr[1]);
			continue;
		}
		const defs = exact_defs(ins);
		const clears = defs.map((d) => clears_upper(ins, d, zero));
		defs.forEach((d, k) => {
			if (!/^[wx]\d+$/.test(d)) return;
			if (clears[k]) zero.add(d.slice(1));
			else zero.delete(d.slice(1));
		});
		// A writeback address is also written.
		for (const o of ins.operands) if (o.kind === "mem") zero.delete(o.base.slice(1));
	}
}

/** `lsl A, S, #n` + `lsr B, S, #width-n` + `orr D, A, B` is a rotate. */
function combine_rotates(ctx: Ctx, start: number, set: (i: number, t: string) => void): void {
	// The latest shift that wrote each register, while it and its source hold.
	const shifts = new Map<
		string,
		{ op: string; line: number; width: string; src: string; amount: number }
	>();
	for (let i = start; i <= ctx.block_end; i++) {
		const ins = ctx.parsed[i];
		if (!ins) {
			if (strip(ctx.lines[i]) !== "") shifts.clear();
			continue;
		}
		if (CALL_OPS.has(ins.op) || is_tail_jump(ins)) {
			shifts.clear();
			continue;
		}
		const t = strip(ctx.lines[i]);
		const join = /^(?:orr|eor|add) ([wx])(\d+), \1(\d+), \1(\d+)$/.exec(t);
		if (join) {
			const [, width, d, a, b] = join;
			const one = shifts.get(a);
			const two = shifts.get(b);
			const bits = width === "w" ? 32 : 64;
			if (
				one &&
				two &&
				one.op !== two.op &&
				one.src === two.src &&
				one.width === width &&
				two.width === width &&
				one.amount + two.amount === bits
			) {
				const right = one.op === "lsr" ? one : two;
				const only_here = [one, two].map((s, k) => {
					const reads = w_reads_after(ctx, s.line, k ? b : a, true);
					return reads?.length === 1 && reads[0] === i;
				});
				set(i, `ror ${width}${d}, ${width}${right.src}, #${right.amount}`);
				if (only_here[0]) set(one.line, "");
				if (only_here[1]) set(two.line, "");
			}
		}
		for (const d of exact_defs(ctx.parsed[i]!)) {
			if (!/^[wx]\d+$/.test(d)) continue;
			const n = d.slice(1);
			shifts.delete(n);
			for (const [k, s] of shifts) if (s.src === n) shifts.delete(k);
		}
		for (const o of ins.operands) if (o.kind === "mem") shifts.delete(o.base.slice(1));
		const shift = /^(lsl|lsr) ([wx])(\d+), \2(\d+), #(\d+)$/.exec(t);
		if (shift && shift[3] !== shift[4]) {
			const [, op, width, d, src, amount] = shift;
			shifts.set(d, { op, line: i, width, src, amount: Number(amount) });
		}
	}
}

function rewrite_block(ctx: Ctx, start: number): boolean {
	let changed = false;
	const set = (i: number, t: string): void => {
		ctx.lines[i] = t;
		ctx.parsed[i] = t === "" ? null : parse_asm_instruction_shared(t, i + 1);
		changed = true;
	};
	for (let i = start; i <= ctx.block_end; i++) {
		const m = MASK_RE.exec(strip(ctx.lines[i]));
		if (m) set(i, `mov w${m[1]}, w${m[2]}`);
	}
	// Narrow, last def first: a narrowed def's operands become w reads,
	// which lets the defs feeding them narrow too.
	for (let i = ctx.block_end; i >= start; i--) {
		const ins = ctx.parsed[i];
		if (!ins) continue;
		const d = def_reg(ins);
		if (!d) continue;
		const t = strip(ctx.lines[i]);
		const w = narrowed(ins, t);
		if (w === null) continue;
		const reads = w_reads_after(ctx, i, d.slice(1));
		if (reads === null) continue;
		set(i, w);
	}
	use_known_zero(ctx, start, set);
	// Forward `mov wT, wS` into its w reads.
	for (let i = start; i <= ctx.block_end; i++) {
		const m = /^mov w(\d+), w(\d+)$/.exec(strip(ctx.lines[i]));
		if (!m || m[1] === m[2]) continue;
		const [, tn, sn] = m;
		const reads = w_reads_after(ctx, i, tn);
		if (reads === null || reads.length === 0) continue;
		// S unchanged up to the last read, and no read also writes T before
		// it (the last read may: `add w13, w1, w0` → still reads wS first).
		let ok = true;
		const last = reads[reads.length - 1];
		for (let j = i + 1; j < last; j++) {
			const ins = ctx.parsed[j];
			if (ins && exact_defs(ins).some((r) => r === `x${sn}` || r === `w${sn}`)) ok = false;
		}
		if (!ok) continue;
		for (const j of reads) {
			const ins = ctx.parsed[j]!;
			// Replace only the read positions: rebuild from the def part.
			const t = strip(ctx.lines[j]);
			const defs = exact_defs(ins);
			const sp = t.indexOf(" ");
			const opname = t.slice(0, sp);
			const ops = t.slice(sp + 1).split(", ");
			const ndef =
				defs.length > 0 && !["str", "stp", "cmp", "cmn", "tst", "ccmp", "ccmn"].includes(ins.op)
					? 1
					: 0;
			for (let k = ndef; k < ops.length; k++) {
				ops[k] = ops[k].replace(new RegExp(`\\bw${tn}\\b`, "g"), `w${sn}`);
			}
			set(j, `${opname} ${ops.join(", ")}`);
		}
		set(i, "");
	}
	// Retarget `op wT, …` + `mov wC, wT` (T dead after).
	for (let i = start; i < ctx.block_end; i++) {
		const ins = ctx.parsed[i];
		if (!ins) continue;
		let j = i + 1;
		while (j <= ctx.block_end && !ctx.parsed[j]) j++;
		if (j > ctx.block_end) break;
		const m = /^mov w(\d+), w(\d+)$/.exec(strip(ctx.lines[j]));
		if (!m || m[1] === m[2]) continue;
		const t = strip(ctx.lines[i]);
		const dm = /^(\w+) w(\d+), (.*)$/.exec(t);
		if (!dm || dm[2] !== m[2]) continue;
		const defs = exact_defs(ins);
		if (defs.length !== 1 || defs[0] !== `w${m[2]}`) continue;
		if (["ldr", "ldrb", "ldrh", "ldrsw", "ldp"].includes(ins.op)) continue;
		const after = w_reads_after(ctx, j, m[2]);
		if (after === null || after.length > 0) continue;
		set(i, `${dm[1]} w${m[1]}, ${dm[3]}`);
		set(j, "");
	}
	combine_rotates(ctx, start, set);
	return changed;
}

export function narrow_dead_upper_lines(input: string[]): string[] {
	let out: string[] | null = null;
	for (const [s, e] of function_chunk_bounds(input)) {
		const chunk = input.slice(s, e);
		if (!chunk.some((l) => CANDIDATE_RE.test(l))) continue;
		const a = analyze_cfg(chunk.join("\n"));
		if (!a) continue;
		const lines = a.lines.slice();
		const local_labels = new Set<string>();
		for (const l of lines) {
			const m = /^\s*([A-Za-z_.$][\w.$]*):\s*$/.exec(l);
			if (m) local_labels.add(m[1]);
		}
		const parsed = a.parsed.slice();
		let changed = false;
		for (const b of a.blocks) {
			// Block ends are inclusive; its live-out is the successors' live-in.
			const lo = new_mask();
			for (const sc of b.succ) mask_or(lo, a.live_in[sc]);
			const ctx: Ctx = {
				lines,
				parsed,
				block_end: b.end,
				local_labels,
				live_out: (name) => xw_live(lo, name),
			};
			if (rewrite_block(ctx, b.start)) changed = true;
		}
		if (!changed) continue;
		out ??= input.slice();
		for (let k = 0; k < lines.length && s + k < e; k++) out[s + k] = lines[k];
	}
	return out ?? input;
}
