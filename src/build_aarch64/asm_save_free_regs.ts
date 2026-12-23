import { analyze_cfg } from "./asm_cycle_dead_moves.ts";
import { function_end, function_entries, function_names } from "./asm_function_extent.ts";
import {
	defs_mask,
	MASK_WORDS,
	mask_or,
	type RegMask,
	transfer_mask,
	xw_live,
} from "./asm_liveness.ts";

/**
 * Callee-saved registers that hold nothing across a call.
 *
 * Values are put in x19–x28 before anyone knows whether a call falls inside
 * their live range: the method ABI parks `self` and its parameters there,
 * and so does the NIR allocator. When none does, a scratch register serves
 * as well, and the save on entry and the restore on every return go:
 *
 *     str x23, [sp, #-16]!                mov x9, x2
 *     mov x23, x2                         add x0, x0, x9
 *     add x0, x0, x23              →      bl _malloc
 *     bl _malloc
 *     ldr x23, [sp], #16
 *
 * Renames x19–x28 to x9–x15 over the whole function. Soundness:
 * - exact liveness (analyze_cfg) finds the register dead after every call
 *   (`bl`, `blr`), whose callee may overwrite the scratch register. A system
 *   call leaves both alone.
 * - The scratch register is named nowhere in the function, or is never live,
 *   or written, where the renamed one is.
 * - The prologue is the plain one: pushes, parameter moves, then the frame's
 *   `sub`. Every epilogue pops the register once. Nothing is addressed at or
 *   above the frame through x29 (incoming stack arguments sit a fixed
 *   distance above the saves).
 * - The parameter moves of the prologue go below it. The argument registers
 *   they read are untouched until then.
 *
 * Kill-switch: `set_save_free_regs_enabled(false)`.
 */

let save_free_on = true;

export function save_free_regs_enabled(): boolean {
	return save_free_on;
}

export function set_save_free_regs_enabled(enabled: boolean): void {
	save_free_on = enabled;
}

const SCRATCH = ["x9", "x10", "x11", "x12", "x13", "x14", "x15"];
const LDP_FRAME = "ldp x29, x30, [sp], #16";
const SAVED = "x(?:19|2[0-8])";
const SAVE_RE = new RegExp(`^str (${SAVED}), \\[sp, #-16\\]!$`);
const SAVE_PAIR_RE = new RegExp(`^stp (${SAVED}), (${SAVED}), \\[sp, #-(?:16|32)\\]!$`);
const RESTORE_RE = new RegExp(`^ldr (${SAVED}), \\[sp\\], #16$`);
const RESTORE_PAIR_RE = new RegExp(`^ldp (${SAVED}), (${SAVED}), \\[sp\\], #(?:16|32)$`);
const PARK_RE = new RegExp(`^mov ${SAVED}, x[0-7]$`);
const OTHER_PROLOGUE_RE = /^(?:str d\d+, \[sp, #-16\]!|\/\/.*)?$/;
const X29_OFFSET_RE = /\[x29, #(-?\d+)|\bx29, #(\d+)/;

/** A push of the prologue and the pops that undo it. */
interface Save {
	regs: string[];
	push: number;
	pops: number[];
}

/** What a called function overwrites, and a note that the caller now keeps a
 *  value in a scratch register across it (asm_call_clobbers.ts). */
export interface CalleeClobbers {
	/** The registers `name` may overwrite, or null when it isn't known. */
	of(name: string): RegMask | null;
	rely(name: string, reg: string): void;
}

/** Move the callee-saved registers of the function in [start, end) to scratch
 *  ones where that is safe. With `callees`, one that is live across calls
 *  moves too, if every callee is known to leave the scratch register alone. */
export function free_saved_registers(
	lines: string[],
	start: number,
	end: number,
	callees?: CalleeClobbers,
): boolean {
	const saves: Save[] = [];
	const parks: number[] = [];
	let frame = 0;
	let body = -1;
	for (let i = start + 1; i < end; i++) {
		const t = lines[i].trim();
		if (t === "mov x29, sp") {
			body = i + 1;
			break;
		}
		const one = SAVE_RE.exec(t);
		const two = SAVE_PAIR_RE.exec(t);
		if (one || two) {
			if (frame > 0) return false;
			saves.push({ regs: one ? [one[1]] : [two![1], two![2]], push: i, pops: [] });
			continue;
		}
		const sub = /^sub sp, sp, #(\d+)$/.exec(t);
		if (sub) frame += Number(sub[1]);
		else if (PARK_RE.test(t)) parks.push(i);
		else if (!OTHER_PROLOGUE_RE.test(t)) return false;
	}
	if (body < 0 || saves.length === 0) return false;

	let epilogues = 0;
	const pops = new Set<number>();
	for (let i = body; i < end; i++) {
		const t = lines[i].trim();
		if (t === LDP_FRAME) epilogues++;
		const one = RESTORE_RE.exec(t);
		const two = one ? null : RESTORE_PAIR_RE.exec(t);
		if (one || two) {
			const save = saves.find((s) =>
				one
					? s.regs.length === 1 && s.regs[0] === one[1]
					: s.regs.length === 2 && s.regs[0] === two![1] && s.regs[1] === two![2],
			);
			if (save) {
				save.pops.push(i);
				pops.add(i);
			}
		}
		const x29 = X29_OFFSET_RE.exec(t);
		if (x29) {
			const off = Number(x29[1] ?? x29[2]);
			if (off < 0 || off >= frame) return false;
		}
	}
	if (epilogues === 0) return false;
	const open = saves.filter((s) => s.pops.length === epilogues);
	if (open.length === 0) return false;

	const chunk = lines.slice(start, end);
	const a = analyze_cfg(chunk.join("\n"));
	if (!a || a.lines.length !== chunk.length) return false;
	// Where each register is live after the line, or written by it, and which
	// of them a call would lose.
	const wanted = new Set(open.flatMap((s) => s.regs));
	const busy = new Map<string, Uint8Array>();
	for (const r of [...wanted, ...SCRATCH]) busy.set(r, new Uint8Array(chunk.length));
	const crosses = new Map<string, Set<string>>();
	const clobbers = new Map<string, RegMask | null>();
	for (let bi = 0; bi < a.blocks.length; bi++) {
		const blk = a.blocks[bi];
		const live = new Uint32Array(MASK_WORDS);
		for (const s of blk.succ) mask_or(live, a.live_in[s]);
		for (let i = blk.end; i >= blk.start; i--) {
			if (a.kind[i] !== "instr") continue;
			const p = a.parsed[i];
			if (!p) return false;
			const call = p.op === "bl" || p.op === "blr";
			const target = p.operands[0];
			const callee = p.op === "bl" && target?.kind === "label" ? target.name : "";
			if (call && !clobbers.has(callee)) {
				clobbers.set(callee, (callee && callees?.of(callee)) || null);
			}
			const defs = (call && clobbers.get(callee)) || defs_mask(p);
			for (const [r, at] of busy) {
				const lives = xw_live(live, r);
				if (lives && call && wanted.has(r)) {
					const over = crosses.get(r);
					if (over) over.add(callee);
					else crosses.set(r, new Set([callee]));
				}
				if (lives || xw_live(defs, r)) at[i] = 1;
			}
			transfer_mask(p, live);
		}
	}

	const named = new Set<string>();
	for (const l of chunk) for (const m of l.matchAll(/\b[xw](\d+)\b/g)) named.add(`x${m[1]}`);
	const home = new Map<string, string>();
	// Single saves first: each takes one register to drop a push and its pops.
	for (const save of [...open].sort((x, y) => x.regs.length - y.regs.length)) {
		// Half a pair saves nothing.
		const crossed = save.regs.map((r) => [...(crosses.get(r) ?? [])]);
		if (crossed.some((over) => over.some((c) => !clobbers.get(c)))) continue;
		const picked: string[] = [];
		for (const [k, r] of save.regs.entries()) {
			const mine = busy.get(r)!;
			const free = (s: string): boolean =>
				!picked.includes(s) &&
				!crossed[k].some((c) => xw_live(clobbers.get(c)!, s)) &&
				(!named.has(s) || !busy.get(s)!.some((b, i) => b !== 0 && mine[i] !== 0));
			const s = SCRATCH.find((c) => !named.has(c) && free(c)) ?? SCRATCH.find(free);
			if (!s) break;
			picked.push(s);
		}
		if (picked.length < save.regs.length) continue;
		save.regs.forEach((r, k) => {
			const s = picked[k];
			home.set(r, s);
			for (const c of crossed[k]) callees!.rely(c, s);
			const at = busy.get(s)!;
			const mine = busy.get(r)!;
			// Unnamed, it was live nowhere (a system call reads every
			// register as far as the liveness model knows).
			if (!named.has(s)) at.fill(0);
			for (let i = 0; i < at.length; i++) at[i] |= mine[i];
			named.add(s);
		});
		lines[save.push] = "";
		for (const i of save.pops) lines[i] = "";
	}
	if (home.size === 0) return false;
	const rename = (l: string): string =>
		l.replace(/\b([xw])(19|2[0-8])\b/g, (all, w: string, n: string) => {
			const s = home.get(`x${n}`);
			return s ? w + s.slice(1) : all;
		});
	const moved: string[] = [];
	for (const i of parks) {
		const t = rename(lines[i].trim());
		if (t === lines[i].trim()) continue;
		moved.push(t);
		lines[i] = "";
	}
	for (let i = body; i < end; i++) if (!pops.has(i)) lines[i] = rename(lines[i]);
	if (moved.length) lines[body - 1] = `${lines[body - 1]}\n${moved.join("\n")}`;
	return true;
}

/** save_free_regs over lines: returns `input` itself when nothing changed. */
export function save_free_regs_lines(input: string[]): string[] {
	if (!save_free_on) return input;
	const lines = input.slice();
	const entries = function_entries(lines);
	const names = entries.length > 0 ? function_names(lines) : new Set<string>();
	let any = false;
	for (let c = 0; c < entries.length; c++) {
		const hard_end = c + 1 < entries.length ? entries[c + 1] : lines.length;
		if (free_saved_registers(lines, entries[c], function_end(lines, entries[c], names, hard_end))) {
			any = true;
		}
	}
	return any ? lines : input;
}
