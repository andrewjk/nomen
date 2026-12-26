import { is_panic_branch, line_ends_straight_line } from "./asm_classify.ts";
import { analyze_cfg } from "./asm_cycle_dead_moves.ts";
import { function_end, function_entries, function_names } from "./asm_function_extent.ts";
import {
	defs_mask,
	exact_defs,
	MASK_WORDS,
	mask_or,
	reads_mask,
	transfer_mask,
	xw_live,
} from "./asm_liveness.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Pushes that only free a register for a few lines use a scratch one instead.
 *
 * Code spliced into a function borrows registers it knows nothing about, so it
 * saves them on the stack around itself:
 *
 *     stp x20, x21, [sp, #-16]!
 *     ldr x20, [x19, #24]                 ldr x9, [x19, #24]
 *     add x20, x20, x23, lsl #4     →     add x9, x9, x23, lsl #4
 *     ldp x0, x1, [x20]                   ldp x0, x1, [x9]
 *     ldp x20, x21, [sp], #16
 *
 * Pushes whose register keeps its value until the pop are asm_push_pop.ts's.
 * This pass takes the ones that don't: each register changed in between is
 * renamed there, or, where its pushed value is read first or popped somewhere
 * else, copied to the scratch register at the push and back at the pop.
 *
 * Soundness:
 * - between the two halves control is on a straight line with no call (it may
 *   leave for a panic, which reads neither), and nothing names sp, so the pop reads what the push wrote;
 * - the scratch register is not named there, and exact liveness (analyze_cfg)
 *   finds it dead after the pop, so nobody else's value is in it;
 * - a renamed register is written before it is read and gets its own value
 *   back at the pop, so no value of it crosses either half. This keeps a
 *   callee-saved register the function never saved as the caller left it.
 *
 * Kill-switch: `set_push_scratch_enabled(false)`.
 */

let push_scratch_on = true;

export function push_scratch_enabled(): boolean {
	return push_scratch_on;
}

export function set_push_scratch_enabled(enabled: boolean): void {
	push_scratch_on = enabled;
}

const SCRATCH = ["x9", "x10", "x11", "x12", "x13", "x14", "x15", "x8", "x7", "x6", "x5", "x4"];
const PUSH_RE = /^(?:str (x\d+)|stp (x\d+), (x\d+)), \[sp, #-16\]!$/;
const POP_RE = /^(?:ldr (x\d+)|ldp (x\d+), (x\d+)), \[sp\], #16$/;
const LABEL_RE = /^(?:[A-Za-z_.$][\w.$]*|\d+):/;
const SP_RE = /\b(?:sp|wsp|svc)\b/;
/** Lines scanned past a push before giving up. */
const WINDOW = 24;

function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

function registers(m: RegExpExecArray): string[] {
	return m[1] ? [m[1]] : [m[2], m[3]];
}

interface Region {
	push: number;
	pop: number;
	pushed: string[];
	popped: string[];
	/** The pushed registers written in between. */
	changed: Set<string>;
	named: Set<string>;
}

function find_region(lines: string[], push: number, end: number): Region | null {
	const m = PUSH_RE.exec(code(lines[push]));
	if (!m) return null;
	const pushed = registers(m);
	const changed = new Set<string>();
	const named = new Set<string>(pushed);
	let seen = 0;
	for (let j = push + 1; j < end && seen < WINDOW; j++) {
		const t = code(lines[j]);
		if (t === "") continue;
		seen++;
		const pop = POP_RE.exec(t);
		if (pop) {
			const popped = registers(pop);
			if (popped.length !== pushed.length || changed.size === 0) return null;
			for (const r of popped) named.add(r);
			return { push, pop: j, pushed, popped, changed, named };
		}
		if (is_panic_branch(t)) continue;
		if (LABEL_RE.test(t) || t.startsWith(".") || SP_RE.test(t) || line_ends_straight_line(t)) {
			return null;
		}
		const instr = parse_asm_instruction_shared(lines[j], j + 1);
		if (!instr) return null;
		for (const d of exact_defs(instr)) {
			const x = `x${d.slice(1)}`;
			if (/^[xw]\d+$/.test(d) && pushed.includes(x)) changed.add(x);
		}
		for (const r of t.matchAll(/\b[xw](\d+)\b/g)) named.add(`x${r[1]}`);
	}
	return null;
}

/** Whether the region writes `reg` in full before anything in it reads it. */
function written_first(lines: string[], region: Region, reg: string): boolean {
	for (let i = region.push + 1; i < region.pop; i++) {
		const instr = code(lines[i]) === "" ? null : parse_asm_instruction_shared(lines[i], i + 1);
		if (!instr) continue;
		if (xw_live(reads_mask(instr), reg)) return false;
		if (xw_live(defs_mask(instr), reg)) return true;
	}
	return false;
}

function rewrite_function(lines: string[], start: number, end: number): boolean {
	const regions: Region[] = [];
	// The prologue's own pushes are never popped on a straight line.
	for (let i = start + 1; i < end; i++) {
		const region = find_region(lines, i, end);
		if (!region) continue;
		regions.push(region);
		i = region.pop;
	}
	if (regions.length === 0) return false;
	const chunk = lines.slice(start, end);
	const a = analyze_cfg(chunk.join("\n"));
	if (!a || a.lines.length !== chunk.length) return false;
	let any = false;
	for (const region of regions) {
		const pop = region.pop - start;
		const blk = a.blocks.find((b) => b.start <= pop && pop <= b.end);
		if (!blk) continue;
		const live = new Uint32Array(MASK_WORDS);
		for (const s of blk.succ) mask_or(live, a.live_in[s]);
		let known = true;
		for (let i = blk.end; i > pop; i--) {
			if (a.kind[i] !== "instr") continue;
			const p = a.parsed[i];
			if (!p) known = false;
			else transfer_mask(p, live);
		}
		if (known && rewrite_region(lines, region, (r) => xw_live(live, r))) any = true;
	}
	return any;
}

function rewrite_region(
	lines: string[],
	region: Region,
	live_after: (reg: string) => boolean,
): boolean {
	const { push, pop, pushed, popped, changed, named } = region;
	const free = SCRATCH.filter((s) => !named.has(s) && !live_after(s));
	const saves: string[] = [];
	const renames = new Map<string, string>();
	let moves: [string, string][] = [];
	for (let k = 0; k < pushed.length; k++) {
		const from = pushed[k];
		const to = popped[k];
		if (!changed.has(from)) {
			if (to !== from) moves.push([to, from]);
			continue;
		}
		const s = free.shift();
		if (!s) return false;
		if (to === from && written_first(lines, region, from)) {
			renames.set(from.slice(1), s.slice(1));
			continue;
		}
		saves.push(`mov ${s}, ${from}`);
		moves.push([to, s]);
	}
	// Neither move may overwrite the other's source.
	if (moves.length === 2 && moves[0][0] === moves[1][1]) {
		if (moves[1][0] === moves[0][1]) return false;
		moves = [moves[1], moves[0]];
	}
	// A renamed register can't also be what another pop loads or reads.
	for (const r of renames.keys()) if (moves.some((m) => m.includes(`x${r}`))) return false;
	for (let i = push + 1; i < pop; i++) {
		lines[i] = lines[i].replace(/\b([xw])(\d+)\b/g, (all, w: string, n: string) => {
			const s = renames.get(n);
			return s ? w + s : all;
		});
	}
	lines[push] = saves.join("\n");
	lines[pop] = moves.map(([to, from]) => `mov ${to}, ${from}`).join("\n");
	return true;
}

/** push_scratch over lines: returns `input` itself when nothing changed. */
export function push_scratch_lines(input: string[]): string[] {
	if (!push_scratch_on) return input;
	let lines = input;
	// Inner pairs go first; the ones around them follow on the next round.
	for (let round = 0; round < 4; round++) {
		const next = lines.slice();
		const entries = function_entries(next);
		const names = entries.length > 0 ? function_names(next) : new Set<string>();
		let any = false;
		for (let c = 0; c < entries.length; c++) {
			const hard_end = c + 1 < entries.length ? entries[c + 1] : next.length;
			const end = function_end(next, entries[c], names, hard_end);
			if (rewrite_function(next, entries[c], end)) any = true;
		}
		if (!any) break;
		lines = next.flatMap((l) => (l.includes("\n") ? l.split("\n") : [l]));
	}
	return lines;
}
