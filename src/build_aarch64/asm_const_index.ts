import { line_ends_straight_line } from "./asm_classify.ts";
import {
	analyze_function_at_lines,
	function_chunk_bounds,
	live_after_lines,
} from "./asm_cycle_dead_moves.ts";
import type { AsmInstruction } from "./asm_ir.ts";
import { exact_defs, xw_live } from "./asm_liveness.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Constant-index addressing.
 *
 * The emitters stage a literal array index through a register and address
 * the element with the register-offset form, and a frame-resident array's
 * base through `add x9, x29, #off`:
 *
 *     mov x1, #1
 *     add x9, x29, #192
 *     ldr x0, [x9, x1, lsl #3]
 *
 * When the index register provably holds `#k` the access takes the
 * immediate form `[x9, #k<<s]`, and when the base is a frame address it
 * reads x29 directly: `ldr x0, [x29, #200]`. The staging `mov`/`add` are
 * then deleted when exact CFG liveness shows their register dead.
 *
 * Soundness:
 * - Constants and frame bases are tracked per straight-line run from their
 *   defining line: a label or directive (join point), any branch, call or
 *   return, an unparsed line, or any write of the register (exact defs plus
 *   memory write-back bases) ends the fact.
 * - Only the plain register-offset form folds: `[xB, xI]` or
 *   `[xB, xI, lsl #s]` with an x-form index (no extend, no write-back), and
 *   only when the result fits the scaled unsigned-immediate encoding of the
 *   access size (offset a multiple of the size, at most 4095 units).
 * - A folded line's staging def is deleted only when its register is dead
 *   just after it in the function's exact liveness — the fold itself never
 *   depends on deletion. A function the CFG model cannot analyze keeps its
 *   defs (the folds still stand).
 */

let const_index_on = true;

export function const_index_enabled(): boolean {
	return const_index_on;
}

export function set_const_index_enabled(enabled: boolean): void {
	const_index_on = enabled;
}

const MEM_RE =
	/^(ldr|str|ldrb|strb|ldrh|strh|ldrsw|ldrsb|ldrsh) ([wxdsqhb]\d+), \[(x\d+|sp), (x\d+)(?:, lsl #(\d))?\]$/;
const MOV_IMM_RE = /^mov (x\d+), #(\d+)$/;
// A constant-indexed address: `add xD, xB, xI, lsl #s` with xI holding #k.
const ADD_IDX_RE = /^add (x\d+), (x\d+), (x\d+)(?:, lsl #(\d))?$/;
const ADD_IMM_RE = /^add (x\d+), (x\d+), #(\d+)$/;
// Immediate-offset single-register access through a tracked base.
const MEM_IMM_RE =
	/^(ldr|str|ldur|stur|ldrb|strb|ldrh|strh|ldrsw|ldrsb|ldrsh) ([wxdsqhb]\d+), \[(x\d+)(?:, #(-?\d+))?\]$/;
const FRAME_ADD_RE = /^add (x\d+), x29, #(\d+)$/;
const LABEL_RE = /^(?:[A-Za-z_.$][\w.$]*|\d+):/;

/** Bytes moved by a load/store mnemonic + transfer register. */
function access_size(op: string, rt: string): number {
	if (op === "ldrb" || op === "strb" || op === "ldrsb") return 1;
	if (op === "ldrh" || op === "strh" || op === "ldrsh") return 2;
	if (op === "ldrsw") return 4;
	switch (rt[0]) {
		case "x":
		case "d":
			return 8;
		case "w":
		case "s":
			return 4;
		case "q":
			return 16;
		case "h":
			return 2;
		default:
			return 1;
	}
}

/** Registers `instr` writes (either view, as x-names), write-back bases included. */
function written_x(instr: AsmInstruction): string[] {
	const out: string[] = [];
	for (const d of exact_defs(instr)) {
		if (/^[xw]\d+$/.test(d)) out.push(`x${d.slice(1)}`);
	}
	for (const o of instr.operands) {
		if (o.kind === "mem" && o.writeback !== undefined) out.push(o.base);
	}
	return out;
}

/** Fold one function chunk in place; returns the def lines whose register
 *  a fold stopped reading (deletion candidates). */
function fold_chunk(out: string[], start: number, end: number): Set<number> {
	const consts = new Map<string, { k: number; line: number }>();
	const frames = new Map<string, { off: number; line: number }>();
	// xD = xB + off (xB not x29/sp; killed when either register is written).
	const addrs = new Map<string, { base: string; off: number; line: number }>();
	const fed = new Set<number>();
	const forget = (reg: string): void => {
		consts.delete(reg);
		frames.delete(reg);
		addrs.delete(reg);
		for (const [d, a] of addrs) if (a.base === reg) addrs.delete(d);
	};
	const clear = (): void => {
		consts.clear();
		frames.clear();
		addrs.clear();
	};
	for (let i = start; i < end; i++) {
		const t = out[i].trim();
		if (t === "" || t.startsWith("//")) continue;
		if (LABEL_RE.test(t) || t.startsWith(".") || line_ends_straight_line(t)) {
			clear();
			continue;
		}
		const m = MEM_RE.exec(t);
		if (m) {
			const [, op, rt, base, idx, sh] = m;
			const c = consts.get(idx);
			if (c) {
				let off = c.k * (1 << Number(sh ?? "0"));
				let new_base = base;
				const f = frames.get(base);
				if (f) {
					off += f.off;
					new_base = "x29";
				}
				const size = access_size(op, rt);
				// A load into the base or index register still folds (the
				// address is read before the write); the facts die below.
				if (off % size === 0 && off / size <= 4095) {
					out[i] = `${op} ${rt}, [${new_base}, #${off}]`;
					fed.add(c.line);
					if (f) fed.add(f.line);
				}
			}
		}
		const mi = MEM_IMM_RE.exec(t);
		if (mi) {
			const [, op, rt, base, f] = mi;
			const a = addrs.get(base);
			if (a) {
				const off = a.off + Number(f ?? "0");
				const size = access_size(op, rt);
				const plain = op.replace(/^(ld|st)ur/, "$1r");
				const unscaled = plain.replace(/^(ld|st)r/, "$1ur");
				let text: string | null = null;
				if (off >= 0 && off % size === 0 && off / size <= 4095) {
					text = `${plain} ${rt}, [${a.base}, #${off}]`;
				} else if (off >= -256 && off <= 255) {
					text = `${unscaled} ${rt}, [${a.base}, #${off}]`;
				}
				if (text) {
					out[i] = text;
					fed.add(a.line);
				}
			}
		}
		const ax = ADD_IDX_RE.exec(t);
		if (ax && consts.has(ax[3]) && ax[2] !== "sp" && ax[2] !== "x29") {
			const c = consts.get(ax[3])!;
			const off = c.k * (1 << Number(ax[4] ?? "0"));
			if (off <= 4095) {
				out[i] = `add ${ax[1]}, ${ax[2]}, #${off}`;
				fed.add(c.line);
				const base = ax[2];
				forget(ax[1]);
				if (base !== ax[1]) addrs.set(ax[1], { base, off, line: i });
				continue;
			}
		}
		const ai = ADD_IMM_RE.exec(t);
		if (ai && ai[2] !== "sp" && ai[2] !== "x29") {
			const base = ai[2];
			const off = Number(ai[3]);
			forget(ai[1]);
			if (base !== ai[1]) addrs.set(ai[1], { base, off, line: i });
			continue;
		}
		const mv = MOV_IMM_RE.exec(t);
		if (mv) {
			forget(mv[1]);
			consts.set(mv[1], { k: Number(mv[2]), line: i });
			continue;
		}
		const fa = FRAME_ADD_RE.exec(t);
		if (fa) {
			forget(fa[1]);
			frames.set(fa[1], { off: Number(fa[2]), line: i });
			continue;
		}
		if (consts.size === 0 && frames.size === 0 && addrs.size === 0) continue;
		const ins = parse_asm_instruction_shared(out[i], i + 1);
		if (!ins) {
			clear();
			continue;
		}
		for (const r of written_x(ins)) forget(r);
	}
	return fed;
}

export function fold_constant_indexes_lines(input: string[]): string[] {
	if (!const_index_on) return input;
	let out: string[] | null = null;
	for (const [start, end] of function_chunk_bounds(input)) {
		// Cheap prefilter: a register-offset access or a register-indexed
		// add somewhere in the chunk.
		let any = false;
		for (let i = start; i < end; i++) {
			const l = input[i];
			if ((l.includes("[") && MEM_RE.test(l.trim())) || ADD_IDX_RE.test(l.trim())) {
				any = true;
				break;
			}
		}
		if (!any) continue;
		const work: string[] = out ?? input.slice();
		const fed = fold_chunk(work, start, end);
		if (fed.size === 0) continue;
		out = work;
		// Delete staging defs whose register is now dead (exact liveness
		// over the rewritten chunk).
		// Analyze from a line INSIDE the chunk: the chunk-start lookup scans
		// backward from its argument, so the chunk's own first line would
		// resolve to the previous function.
		const an = analyze_function_at_lines(work, fed.values().next().value!);
		if (!an) continue;
		const after = live_after_lines(an.a);
		for (const line of fed) {
			const rel = line - an.offset;
			if (rel < 0 || rel >= after.length) continue;
			const la = after[rel];
			if (!la) continue;
			const t = work[line].trim();
			const reg = (MOV_IMM_RE.exec(t) ?? FRAME_ADD_RE.exec(t) ?? ADD_IMM_RE.exec(t))?.[1];
			if (reg && !xw_live(la, reg)) work[line] = "";
		}
	}
	return out ?? input;
}
