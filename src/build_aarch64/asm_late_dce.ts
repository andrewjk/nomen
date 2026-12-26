import { analyze_cfg, function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import { function_end, function_names } from "./asm_function_extent.ts";
import type { AsmInstruction } from "./asm_ir.ts";
import { with_call_reads } from "./asm_leaf_param_regs.ts";
import { exact_defs, MASK_WORDS, mask_or, transfer_mask, xw_live } from "./asm_liveness.ts";
import { is_fact_line } from "./param_fields.ts";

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
 * says no path reads it, or only to compute values nothing reads.
 * A pair load with one half unread becomes a load of the other.
 * Flag-setting ops, stores, calls, branches and
 * writeback addresses stay. Callee-saved registers stay too: the liveness
 * model doesn't count their restore as a use of the caller's value.
 *
 * Frame slots go the same way: a slot whose loads feed nothing but stores
 * back into such slots holds nothing anyone reads, so its loads and stores
 * all go (an inlined loop leaves one: its scan variable homed in the frame,
 * loaded before the loop and stored after it, read by neither). See
 * dead_slots for the conditions.
 *
 * Kill-switch: `set_late_dce_enabled(false)`; the slot half alone,
 * `set_dead_slots_enabled(false)`.
 */

let late_dce_on = true;

export function late_dce_enabled(): boolean {
	return late_dce_on;
}

export function set_late_dce_enabled(enabled: boolean): void {
	late_dce_on = enabled;
}

let dead_slots_on = true;

export function dead_slots_enabled(): boolean {
	return dead_slots_on;
}

/** The frame-slot half alone (see dead_slots). */
export function set_dead_slots_enabled(enabled: boolean): void {
	dead_slots_on = enabled;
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

const PAIR_LOAD_RE = /^(\s*)ldp (x\d+), (x\d+), \[(x\d+|sp)(?:, #(\d+))?\]\s*(?:\/\/.*)?$/;

/**
 * What to put in place of a pair load (a string's pointer and length) when
 * nothing reads one half, or either: the other half's load, or "" for none.
 */
function narrowed_pair(line: string, live: Uint32Array): string | undefined {
	const m = PAIR_LOAD_RE.exec(line);
	if (!m) return undefined;
	const [, indent, first, second, base] = m;
	const unread = (reg: string): boolean => Number(reg.slice(1)) <= 17 && !xw_live(live, reg);
	const at = Number(m[5] ?? 0);
	if (unread(first)) return unread(second) ? "" : `${indent}ldr ${second}, [${base}, #${at + 8}]`;
	return unread(second) ? `${indent}ldr ${first}, [${base}, #${at}]` : undefined;
}

/** late_dce over lines: returns `input` itself when nothing changed. */
export function late_dce_lines(input: string[]): string[] {
	const lines = late_dce_on
		? with_call_reads(input, () => sweep(dead_slots_on ? dead_slots(input) : input))
		: input;
	// The facts have no reader after this.
	return lines.some(is_fact_line) ? lines.filter((l) => !is_fact_line(l)) : lines;
}

/** late_dce without the frame slots, for passes that leave unread values. */
export function drop_unread_lines(input: string[]): string[] {
	return late_dce_on ? with_call_reads(input, () => sweep(input)) : input;
}

function sweep(input: string[]): string[] {
	const drop = new Set<number>();
	const narrowed = new Map<number, string>();
	for (const [start, end] of function_chunk_bounds(input)) {
		const chunk = input.slice(start, end);
		const a = analyze_cfg(chunk.join("\n"));
		if (!a) continue;
		// Liveness solved up from nothing, where the operands of a result
		// nobody reads don't count as read: a value that only feeds itself
		// around a loop (`mov x4, x13` … `mov x13, x4`) never becomes live.
		const live_in: Uint32Array[] = a.blocks.map(() => new Uint32Array(MASK_WORDS));
		const walk = (bi: number, last = false): Uint32Array => {
			const blk = a.blocks[bi];
			const live = new Uint32Array(MASK_WORDS);
			for (const s of blk.succ) mask_or(live, live_in[s]);
			for (let i = blk.end; i >= blk.start; i--) {
				if (a.kind[i] !== "instr") continue;
				const instr = a.parsed[i];
				if (!instr) {
					live.fill(0xffffffff);
					continue;
				}
				const pair = instr.op === "ldp" ? narrowed_pair(chunk[i], live) : undefined;
				if (pair === "" || dead_def(instr, live)) {
					if (last) drop.add(start + i);
					continue;
				}
				if (last && pair) narrowed.set(start + i, pair);
				transfer_mask(instr, live, undefined, a.unread);
			}
			return live;
		};
		for (let again = true; again;) {
			again = false;
			for (let bi = a.blocks.length - 1; bi >= 0; bi--) {
				const live = walk(bi);
				if (live.some((w, k) => w !== live_in[bi][k])) again = true;
				live_in[bi] = live;
			}
		}
		for (let bi = 0; bi < a.blocks.length; bi++) walk(bi, true);
	}
	if (!drop.size && !narrowed.size) return input;
	return input.map((line, i) => narrowed.get(i) ?? line).filter((_, i) => !drop.has(i));
}

const STP_FRAME = "stp x29, x30, [sp, #-16]!";
const FRAME_LINES = new Set([STP_FRAME, "ldp x29, x30, [sp], #16", "mov x29, sp"]);
const SLOT_RE = /^(ldr|str) (x\d+|xzr), \[x29(?:, #(\d+))?\]$/;
const X29_MEM_RE = /\[x29(?:, #(-?\d+))?\]/;

function code_of(line: string): string {
	const t = line.trim();
	const c = t.indexOf("//");
	return c < 0 ? t : t.slice(0, c).trim();
}

/** Bytes an access through `[x29, #off]` may touch: its offset, and 16 to
 *  cover a pair or a q register (wider is never an 8-byte slot's concern). */
function touched(off: number): [number, number] {
	return [off, off + 16];
}

/**
 * Frame slots nothing reads, removed with every load and store of them.
 *
 * In each framed function (its whole extent, past `ret`s and mid-body
 * `.p2align`s), a slot is a candidate when every line that names x29 other
 * than the frame lines is an exact 8-byte `ldr`/`str xN, [x29, #k]`, none
 * other overlaps it, and nothing forms an address from x29 or sp
 * (`add`/`mov` of either, or a non-writeback `[sp, …]` access that could
 * alias a slot): then only those lines touch its bytes. Loads must target
 * x0–x17, as the sweep's own deletions do.
 *
 * The candidates whose loads are all dead, counting stores into candidate
 * slots as no reads, are taken; a candidate with a live load drops out and
 * the check runs again, until it holds for every slot left. What remains
 * never reaches anything outside those slots, so their lines go.
 */
function dead_slots(input: string[]): string[] {
	if (!input.some((l) => l.includes("[x29"))) return input;
	let names: Set<string> | null = null;
	const drop = new Set<number>();
	for (let p = 0; p < input.length; p++) {
		if (code_of(input[p]) !== STP_FRAME) continue;
		names ??= function_names(input);
		const end = function_end(input, p, names);
		take_dead_slots(input, p, end, drop);
		p = end - 1;
	}
	return drop.size ? input.filter((_, i) => !drop.has(i)) : input;
}

function take_dead_slots(input: string[], start: number, end: number, drop: Set<number>): void {
	const slots = new Map<number, { loads: number[]; stores: number[] }>();
	const others: [number, number][] = [];
	for (let i = start; i < end; i++) {
		const t = code_of(input[i]);
		if (t === "" || FRAME_LINES.has(t)) continue;
		if (t.includes("\n")) return;
		if (/\b(?:add|sub|mov|orr) x\d+, (?:x29|sp)\b/.test(t)) return;
		if (/\[sp(?:, #\d+)?\](?!!)/.test(t) && !/\[sp\], #/.test(t)) return;
		if (!/\b(?:x29|w29|fp)\b/.test(t)) continue;
		const m = SLOT_RE.exec(t);
		if (m) {
			const off = Number(m[3] ?? 0);
			let slot = slots.get(off);
			if (!slot) slots.set(off, (slot = { loads: [], stores: [] }));
			(m[1] === "ldr" ? slot.loads : slot.stores).push(i);
			if (m[1] === "ldr" && !/^x(?:\d|1[0-7])$/.test(m[2])) slot.loads.push(-1);
			continue;
		}
		const mm = X29_MEM_RE.exec(t);
		if (!mm || t.indexOf("x29") !== t.lastIndexOf("x29")) return;
		others.push(touched(Number(mm[1] ?? 0)));
	}
	const candidates = new Set<number>();
	for (const [off, slot] of slots) {
		if (slot.loads.includes(-1)) continue;
		if (others.some(([lo, hi]) => lo < off + 8 && off < hi)) continue;
		if ([...slots.keys()].some((o) => o !== off && o < off + 8 && off < o + 8)) continue;
		candidates.add(off);
	}
	while (candidates.size > 0) {
		const blank = new Set<number>();
		for (const off of candidates) for (const i of slots.get(off)!.stores) blank.add(i);
		const live_loads = live_slot_loads(input, start, end, blank);
		if (live_loads === null) return;
		let changed = false;
		for (const off of candidates) {
			if (slots.get(off)!.loads.some((i) => live_loads.has(i))) {
				candidates.delete(off);
				changed = true;
			}
		}
		if (!changed) break;
	}
	for (const off of candidates) {
		const slot = slots.get(off)!;
		for (const i of [...slot.loads, ...slot.stores]) drop.add(i);
	}
}

/** The lines in [start, end) that load a register live right after them,
 *  with the lines in `blank` read as nothing; null when the CFG can't be
 *  modelled. */
function live_slot_loads(
	input: string[],
	start: number,
	end: number,
	blank: Set<number>,
): Set<number> | null {
	const text = input.slice(start, end).map((l, i) => (blank.has(start + i) ? "" : l));
	const live_loads = new Set<number>();
	for (const [cs, ce] of function_chunk_bounds(text)) {
		const lo = start + cs;
		const chunk = text.slice(cs, ce);
		const a = analyze_cfg(chunk.join("\n"));
		if (!a) return null;
		for (let bi = a.blocks.length - 1; bi >= 0; bi--) {
			const blk = a.blocks[bi];
			const live = new Uint32Array(MASK_WORDS);
			for (const s of blk.succ) mask_or(live, a.live_in[s]);
			for (let i = blk.end; i >= blk.start; i--) {
				if (a.kind[i] !== "instr") continue;
				const instr = a.parsed[i];
				if (!instr) {
					live.fill(0xffffffff);
					continue;
				}
				const m = SLOT_RE.exec(code_of(chunk[i]));
				if (m && m[1] === "ldr" && xw_live(live, m[2])) live_loads.add(lo + i);
				transfer_mask(instr, live, undefined, a.unread);
			}
		}
	}
	return live_loads;
}
