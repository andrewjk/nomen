import { analyze_cfg, function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import type { AsmInstruction } from "./asm_ir.ts";
import { exact_defs } from "./asm_liveness.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Register copies of single-store frame slots, across blocks.
 *
 * A parameter homed in the frame is stored once in the prologue and then
 * reloaded wherever statement-at-a-time emission needs it, often while a
 * register still holds the same value — across a loop or a branch, where
 * the straight-line store forwarding (asm_store_forward.ts) cannot see:
 *
 *     str x2, [x29, #16]        ; &pos
 *     mov x7, x2
 *   L.loop: …                   ; x7 untouched
 *   L.done:
 *     str x13, [x7]
 *     ldr x0, [x29, #16]        →   mov x0, x7
 *
 * A forward must-analysis over the function's CFG tracks, per slot, the set
 * of registers known to hold its value at each point: the slot's store
 * seeds it with the stored register, a `mov xB, xA` from a holder adds xB,
 * a reload adds its destination, and any write to a register (calls
 * clobbering x0–x18 included) removes it; a join keeps only the registers
 * every predecessor agrees on. A reload whose destination already holds the
 * value goes; one with another holder becomes a `mov`.
 *
 * Soundness — the slot's bytes hold the one stored value from its store on:
 * - its only store is a 64-bit `str xA, [x29, #N]` in the entry block,
 *   which nothing branches back into, and no other store overlaps it;
 * - the frame never escapes: x29 and sp appear only as the base of a
 *   memory operand, in the frame record push/pop, `mov x29, sp` and the
 *   `sub`/`add sp, sp, #k` adjustments, and an sp-based store is a
 *   pre-indexed push below sp — so no register, callee or store through
 *   another base can address the slot;
 * - a function with a line the CFG model can't parse is left alone.
 *
 * Kill-switch: `set_slot_copies_enabled(false)`.
 */

let slot_copies_on = true;

export function set_slot_copies_enabled(enabled: boolean): void {
	slot_copies_on = enabled;
}

const FRAME_LDR_RE = /^ldr x(\d+), \[x29(?:, #(\d+))?\]$/;
const FRAME_STR_RE = /^str x(\d+), \[x29(?:, #(\d+))?\]$/;
const MOV_RE = /^mov x(\d+), x(\d+)$/;
// x0–x18: what a call may clobber.
const CALLER_SAVED = (1 << 19) - 1;
const ALL = (1 << 29) - 1;
const FRAME_LINES = new Set([
	"stp x29, x30, [sp, #-16]!",
	"ldp x29, x30, [sp], #16",
	"mov x29, sp",
]);

/** x0–x28 → its bit; anything else → 0. */
function bit(name: string): number {
	const m = /^[xw](\d+)$/.exec(name);
	if (!m) return 0;
	const n = Number(m[1]);
	return n <= 28 ? 1 << n : 0;
}

/** Whether `ins` keeps the frame private (see the soundness notes). */
function frame_private(ins: AsmInstruction, text: string): boolean {
	if (FRAME_LINES.has(text)) return true;
	if (/^(sub|add) sp, sp, #\d+$/.test(text)) return true;
	for (const o of ins.operands) {
		if (o.kind === "reg" && (o.name === "x29" || o.name === "sp" || o.name === "fp")) return false;
		if (o.kind === "mem" && o.base === "sp" && ins.op.startsWith("st")) {
			const pushes = o.writeback === "pre" && o.offset?.kind === "imm" && o.offset.value < 0n;
			if (!pushes) return false;
		}
	}
	return true;
}

/** Whether `ins` stores to the frame at an offset or width not known here. */
function unknown_frame_store(ins: AsmInstruction): boolean {
	if (!ins.op.startsWith("st")) return false;
	const mem = ins.operands.find((o) => o.kind === "mem");
	if (!mem || mem.kind !== "mem" || mem.base !== "x29") return false;
	if (mem.writeback !== undefined || mem.scale) return true;
	return (mem.offset && mem.offset.kind !== "imm") || ins.operands[0].kind !== "reg";
}

/** The [lo, hi) frame bytes a store writes through x29, or null when it
 *  writes none (or `unknown_frame_store`). */
function frame_store_bytes(ins: AsmInstruction): [number, number] | null {
	if (!ins.op.startsWith("st")) return null;
	const mem = ins.operands.find((o) => o.kind === "mem");
	const r = ins.operands[0];
	if (!mem || mem.kind !== "mem" || mem.base !== "x29" || r.kind !== "reg") return null;
	const k = mem.offset?.kind === "imm" ? Number(mem.offset.value) : 0;
	let w = r.width === 128 ? 16 : r.width === 32 ? 4 : 8;
	if (ins.op === "strb" || ins.op === "sturb") w = 1;
	if (ins.op === "strh" || ins.op === "sturh") w = 2;
	if (ins.op === "stp" || ins.op === "stnp") w *= 2;
	return [k, k + w];
}

export function slot_copies_lines(input: string[]): string[] {
	if (!slot_copies_on) return input;
	let out: string[] | null = null;
	for (const [start, end] of function_chunk_bounds(input)) {
		const res = slot_copies_chunk(input.slice(start, end));
		if (!res) continue;
		out ??= input.slice();
		for (const [k, text] of res) out[start + k] = text;
	}
	return out ?? input;
}

/** The rewritten lines (chunk-relative index → text), or null. */
function slot_copies_chunk(lines: string[]): Map<number, string> | null {
	// Cheap screen: a frame reload, a label, and a frame store.
	let loads = 0;
	let has_label = false;
	for (const l of lines) {
		const t = l.trim();
		if (FRAME_LDR_RE.test(t)) loads++;
		else if (t.endsWith(":")) has_label = true;
	}
	if (loads < 1 || !has_label) return null;
	// A tail branch (`b` to a label outside the chunk) leaves the function:
	// to this analysis it is a `ret` (same line count, so indices hold).
	const defined = new Set<string>();
	for (const l of lines) {
		const m = /^([\w.$]+):$/.exec(l.trim());
		if (m) defined.add(m[1]);
	}
	const modeled = lines.map((l) => {
		const m = /^b ([\w.$]+)$/.exec(l.trim());
		return m && !defined.has(m[1]) ? "ret" : l;
	});
	const a = analyze_cfg(modeled.join("\n"));
	if (!a || a.blocks.length < 2) return null;
	const n = a.lines.length;
	// Entry block: nothing may branch back into it.
	for (const b of a.blocks) if (b.succ.includes(0)) return null;
	// Frame privacy and the stores into it.
	const stores: { line: number; range: [number, number] }[] = [];
	for (let i = 0; i < n; i++) {
		if (a.kind[i] !== "instr") continue;
		const ins = a.parsed[i];
		if (!ins) return null;
		const text = a.lines[i].trim();
		if (!frame_private(ins, text)) return null;
		if (unknown_frame_store(ins)) return null;
		const r = frame_store_bytes(ins);
		if (r) stores.push({ line: i, range: r });
	}
	// Candidate slots: one store, 64-bit from an x register, entry block.
	const slot_of = new Map<number, number>(); // offset → slot index
	const seed = new Map<number, [number, number]>(); // store line → [slot, reg]
	for (const s of stores) {
		const m = FRAME_STR_RE.exec(a.lines[s.line].trim());
		if (!m || a.line_block[s.line] !== 0) continue;
		const lo = s.range[0];
		const overlaps = stores.filter((o) => o.range[0] < lo + 8 && lo < o.range[1]);
		if (overlaps.length !== 1) continue;
		if (Number(m[1]) > 28) continue;
		const idx = slot_of.size;
		slot_of.set(lo, idx);
		seed.set(s.line, [idx, Number(m[1])]);
	}
	if (slot_of.size === 0) return null;
	const slots = slot_of.size;
	const slot_at = (t: string): [number, number] | undefined => {
		const m = FRAME_LDR_RE.exec(t);
		if (!m) return undefined;
		const s = slot_of.get(Number(m[2] ?? 0));
		return s === undefined ? undefined : [s, Number(m[1])];
	};
	if (!a.lines.some((l) => slot_at(l.trim()) !== undefined)) return null;

	const transfer = (i: number, text: string, ins: AsmInstruction, st: Uint32Array): void => {
		const sd = seed.get(i);
		if (sd) {
			st[sd[0]] = 1 << sd[1];
			return;
		}
		if (ins.op === "bl" || ins.op === "blr" || ins.op === "svc") {
			for (let s = 0; s < slots; s++) st[s] &= ~CALLER_SAVED;
			return;
		}
		const mv = MOV_RE.exec(text);
		const src = mv ? Number(mv[2]) : -1;
		const had = new Uint32Array(slots);
		if (mv && src <= 28) for (let s = 0; s < slots; s++) had[s] = st[s] & (1 << src);
		let kill = 0;
		for (const d of exact_defs(ins)) kill |= bit(d);
		for (const o of ins.operands) if (o.kind === "mem" && o.writeback) kill |= bit(o.base);
		for (let s = 0; s < slots; s++) st[s] &= ~kill;
		if (mv && Number(mv[1]) <= 28) {
			for (let s = 0; s < slots; s++) if (had[s]) st[s] |= 1 << Number(mv[1]);
		}
		const ld = slot_at(text);
		if (ld) st[ld[0]] |= 1 << ld[1];
		const lp = /^ldp x(\d+), x(\d+), \[x29(?:, #(\d+))?\]$/.exec(text);
		if (lp) {
			const k = Number(lp[3] ?? 0);
			const s0 = slot_of.get(k);
			const s1 = slot_of.get(k + 8);
			if (s0 !== undefined && Number(lp[1]) <= 28 && lp[1] !== lp[2]) st[s0] |= 1 << Number(lp[1]);
			if (s1 !== undefined && Number(lp[2]) <= 28) st[s1] |= 1 << Number(lp[2]);
		}
	};

	const blocks = a.blocks;
	const preds: number[][] = blocks.map(() => []);
	blocks.forEach((b, bi) => {
		for (const s of b.succ) preds[s].push(bi);
	});
	// A block the entry can't reach never runs: its out-state must not
	// thin a join (the emitter leaves dead `else_N: b …` stubs behind).
	const reached = new Set<number>([0]);
	const work = [0];
	while (work.length > 0) {
		for (const s of blocks[work.pop()!].succ) {
			if (!reached.has(s)) {
				reached.add(s);
				work.push(s);
			}
		}
	}
	const outs = blocks.map(() => new Uint32Array(slots).fill(ALL));
	const in_of = (bi: number): Uint32Array => {
		const st = new Uint32Array(slots);
		if (bi === 0 || preds[bi].length === 0) return st;
		st.fill(ALL);
		for (const p of preds[bi]) {
			if (!reached.has(p)) continue;
			for (let s = 0; s < slots; s++) st[s] &= outs[p][s];
		}
		return st;
	};
	let changed = true;
	let rounds = 0;
	while (changed) {
		if (++rounds > 50) return null;
		changed = false;
		for (let bi = 0; bi < blocks.length; bi++) {
			const st = in_of(bi);
			for (let i = blocks[bi].start; i <= blocks[bi].end; i++) {
				const ins = a.parsed[i];
				if (a.kind[i] !== "instr" || !ins) continue;
				transfer(i, a.lines[i].trim(), ins, st);
			}
			for (let s = 0; s < slots; s++) {
				if (st[s] !== outs[bi][s]) {
					outs[bi][s] = st[s];
					changed = true;
				}
			}
		}
	}

	const edits = new Map<number, string>();
	for (let bi = 0; bi < blocks.length; bi++) {
		const st = in_of(bi);
		for (let i = blocks[bi].start; i <= blocks[bi].end; i++) {
			const ins = a.parsed[i];
			if (a.kind[i] !== "instr" || !ins) continue;
			const text = a.lines[i].trim();
			const ld = slot_at(text);
			if (ld && !seed.has(i)) {
				const have = st[ld[0]];
				if (have & (1 << ld[1])) {
					edits.set(i, "");
					continue;
				}
				if (have) {
					let r = 0;
					while (!(have & (1 << r))) r++;
					const mv = `mov x${ld[1]}, x${r}`;
					edits.set(i, mv);
					const parsed = parse_asm_instruction_shared(mv, i + 1);
					if (!parsed) return null;
					transfer(i, mv, parsed, st);
					continue;
				}
			}
			transfer(i, text, ins, st);
		}
	}
	return edits.size > 0 ? edits : null;
}
