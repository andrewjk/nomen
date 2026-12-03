/**
 * Carry-chain fold: `cset xT, cc` … `add xD, xA, xT` → `cinc xD, xA, cc`.
 *
 * The per-statement emission materializes a carry/borrow as a 0/1 value
 * (`adds` + `cset hs`, `subs` + `cset lo`) and adds it in a later
 * statement. When no flag-setting instruction, label or control transfer
 * sits between the two, the flags at the add are the flags the cset read,
 * so the add is exactly a conditional increment of its other operand —
 * one instruction that reads the flags directly instead of waiting on the
 * materialized bit (clang's form for multi-limb carry chains).
 *
 * The add rewrite is unconditional once the region is clean. The cset is
 * deleted only when nothing between reads xT and xT is dead after the add
 * (or the add itself redefines xT) — exact CFG liveness over the
 * function chunk (asm_liveness.ts). x registers only; `xA == xT` and an
 * sp/xzr operand are skipped (csinc has no sp form).
 *
 * Kill-switch: `set_cset_cinc_enabled(false)` returns the text unchanged.
 */

import { join_lines, lines_include, split_lines } from "../build_common/asm_lines.ts";
import {
	analyze_function_at_lines,
	function_chunk_start,
	type Analysis,
} from "./asm_cycle_dead_moves.ts";
import { instr_regs } from "./asm_if_convert.ts";
import { is_alias_line } from "./asm_ir.ts";
import { exact_defs, live_before, xw_live } from "./asm_liveness.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

let cinc_on = true;

export function cset_cinc_enabled(): boolean {
	return cinc_on;
}

export function set_cset_cinc_enabled(enabled: boolean): void {
	cinc_on = enabled;
}

const CSET_RE = /^(\s*)cset\s+(x\d+),\s*([a-z]{2})\s*$/;
const ADD_RE = /^(\s*)add\s+(x\d+),\s*(x\d+),\s*(x\d+)\s*$/;

export interface CincCandidate {
	cset_idx: number;
	add_idx: number;
	/** The rewritten add line. */
	cinc: string;
	/** Something between the cset and the add reads xT (keep the cset). */
	read_between: boolean;
	/** The add redefines xT itself (the cset is dead without liveness). */
	add_redefines: boolean;
	xT: string;
}

function is_control_transfer(op: string): boolean {
	return (
		op === "b" ||
		op.startsWith("b.") ||
		op === "bl" ||
		op === "blr" ||
		op === "br" ||
		op === "ret" ||
		op === "svc" ||
		op === "cbz" ||
		op === "cbnz" ||
		op === "tbz" ||
		op === "tbnz"
	);
}

function w_of(x: string): string {
	return `w${x.slice(1)}`;
}

/** Every foldable (cset, add) pair, scanning forward from each cset. */
export function find_cinc_candidates(lines: string[]): CincCandidate[] {
	const out: CincCandidate[] = [];
	for (let i = 0; i < lines.length; i++) {
		const m = CSET_RE.exec(lines[i]);
		if (!m) continue;
		const xT = m[2];
		const cc = m[3];
		const wT = w_of(xT);
		let read_between = false;
		for (let k = i + 1; k < lines.length; k++) {
			const t = lines[k].trim();
			if (t === "" || t.startsWith("//")) continue;
			if (t.endsWith(":") || t.startsWith(".") || is_alias_line(t)) break;
			const instr = parse_asm_instruction_shared(lines[k], k + 1);
			if (!instr) break;
			if (is_control_transfer(instr.op)) break;
			const a = ADD_RE.exec(lines[k]);
			if (a) {
				const [, indent, xD, x1, x2] = a;
				let xA: string | undefined;
				if (x2 === xT && x1 !== xT) xA = x1;
				if (x1 === xT && x2 !== xT) xA = x2;
				if (xA !== undefined) {
					out.push({
						cset_idx: i,
						add_idx: k,
						cinc: `${indent}cinc ${xD}, ${xA}, ${cc}`,
						read_between,
						add_redefines: xD === xT,
						xT,
					});
					break;
				}
			}
			if (instr.setsFlags) break;
			const regs = instr_regs(instr);
			if (regs.includes(xT) || regs.includes(wT)) {
				// A def ends the region (the add would see another xT); a
				// read keeps the cset.
				const defs = exact_defs(instr);
				if (defs.includes(xT) || defs.includes(wT)) break;
				read_between = true;
			}
		}
	}
	return out;
}

/** Phase entry — fold every provable cset+add carry pair. */
export function fold_cset_cinc(code: string): string {
	return join_lines(fold_cset_cinc_lines(split_lines(code)));
}

/** fold_cset_cinc over lines: returns `input` itself when nothing changed. */
export function fold_cset_cinc_lines(input: string[]): string[] {
	if (!cinc_on) return input;
	if (!lines_include(input, "cset")) return input;
	const lines = input.slice();
	const cands = find_cinc_candidates(lines);
	if (cands.length === 0) return input;
	const drop = new Set<number>();
	const replace = new Map<number, string>();
	const chunk_memo = new Map<number, { a: Analysis; offset: number } | null>();
	for (const c of cands) {
		// Each cset scans to its first matching add, and a cset in between
		// redefines xT and ends an earlier scan: adds are claimed once.
		if (replace.has(c.add_idx)) continue;
		replace.set(c.add_idx, c.cinc);
		if (c.read_between) continue;
		if (c.add_redefines) {
			drop.add(c.cset_idx);
			continue;
		}
		const chunk = function_chunk_start(lines, c.add_idx);
		let entry = chunk_memo.get(chunk);
		if (entry === undefined) {
			entry = analyze_function_at_lines(input, c.add_idx);
			chunk_memo.set(chunk, entry);
		}
		if (!entry) continue;
		const f = c.add_idx - entry.offset;
		if (entry.a.line_block[f] < 0) continue;
		const live = live_before(entry.a, entry.a.live_in, f);
		if (!xw_live(live, c.xT)) drop.add(c.cset_idx);
	}
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (drop.has(i)) continue;
		out.push(replace.get(i) ?? lines[i]);
	}
	return out;
}
