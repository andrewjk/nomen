/**
 * Global copy propagation: the coalescer's copy rule (asm_coalesce.ts)
 * carried across labels and branches.
 *
 * The coalescer forgets every copy at a label, so an inlined call's
 * argument staging (`mov x12, x5` before a probe loop) keeps its copy
 * alive through the whole loop: the loop body reads x12 where x5 holds
 * the same value. Here the copies are a forward dataflow fact over the
 * function's CFG: `mov xD, xS` makes D == S, any write to D or S (either
 * width) ends it, and at a join a copy holds only if it holds on every
 * incoming edge. Reads of D where D == S holds read S instead; the copy
 * moves left dead are removed by the dead-move sweep that runs after.
 *
 * Calls (`bl`/`blr`/`svc`) and lines the lift cannot parse forget every
 * copy. Functions run from their `.p2align` label to the next one, so a
 * mid-function `ret` doesn't split them. A function the CFG analysis
 * can't model is left as is.
 *
 * Kill switch: `set_global_copy_prop_enabled(false)`.
 */

import {
	exact_defs,
	has_substitution_conflict,
	has_writeback_mem,
	is_xfam,
	mov_copy_operands,
	reads_of,
	render,
	sibling_reg,
} from "./asm_coalesce.ts";
import { analyze_cfg } from "./asm_cycle_dead_moves.ts";
import { parse_asm_instruction } from "./lift_asm.ts";

let enabled = true;

export function set_global_copy_prop_enabled(on: boolean): void {
	enabled = on;
}

/** dest → source; null is "every copy" (a block not yet reached). */
type Copies = Map<string, string> | null;

function kill(copies: Map<string, string>, reg: string): void {
	const sib = sibling_reg(reg);
	for (const [d, s] of copies) {
		if (d === reg || d === sib || s === reg || s === sib) copies.delete(d);
	}
}

function meet(a: Copies, b: Copies): Copies {
	if (a === null) return b === null ? null : new Map(b);
	if (b === null) return new Map(a);
	const out = new Map<string, string>();
	for (const [d, s] of a) if (b.get(d) === s) out.set(d, s);
	return out;
}

function same(a: Copies, b: Copies): boolean {
	if (a === null || b === null) return a === b;
	if (a.size !== b.size) return false;
	for (const [d, s] of a) if (b.get(d) !== s) return false;
	return true;
}

/** Function bodies: a label right after `.p2align` (any `.globl` between)
 *  up to the next such label or a `.data`/`.text` line. */
function function_ranges(lines: string[]): [number, number][] {
	const starts: number[] = [];
	const stops = new Set<number>();
	let prev = "";
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i].trim();
		if (!t || t.startsWith("//")) continue;
		if (t.startsWith(".data") || t.startsWith(".text")) stops.add(i);
		if (/^[\w.$]+:$/.test(t) && prev.startsWith(".p2align")) starts.push(i);
		if (!t.startsWith(".globl")) prev = t;
	}
	const out: [number, number][] = [];
	for (let k = 0; k < starts.length; k++) {
		let end = k + 1 < starts.length ? starts[k + 1] : lines.length;
		for (let i = starts[k] + 1; i < end; i++) {
			if (stops.has(i)) {
				end = i;
				break;
			}
		}
		out.push([starts[k], end]);
	}
	return out;
}

/** Applies one instruction to the copy state; returns the substituted
 *  line text (or the original) when `rewrite` is set. */
function step(
	copies: Map<string, string>,
	text: string,
	line_no: number,
	rewrite: boolean,
): string {
	const t = text.trim();
	if (!t || t.startsWith("//") || t.startsWith(".") || /^[\w.$]+:$/.test(t)) return text;
	const instr = parse_asm_instruction(text, line_no);
	if (!instr || /^(bl|blr|svc)$/.test(instr.op)) {
		copies.clear();
		return text;
	}
	let out = text;
	const defs = exact_defs(instr);
	if (rewrite && copies.size > 0) {
		const indent = text.match(/^\s*/)?.[0] ?? "";
		if (
			!has_writeback_mem(instr) &&
			!has_substitution_conflict(instr, defs) &&
			render(instr, indent) === text
		) {
			let changed = false;
			const mv = mov_copy_operands(instr);
			for (const r of reads_of(instr)) {
				if (!is_xfam(r.reg)) continue;
				// Copies are x-to-x (all 64 bits equal), so a w read of the
				// destination takes the source's w view.
				const x_src = r.reg[0] === "w" ? copies.get(`x${r.reg.slice(1)}`) : undefined;
				const src = x_src !== undefined ? `w${x_src.slice(1)}` : copies.get(r.reg);
				if (src === undefined) continue;
				// `mov xS, xD` with D == S stays (no self move).
				if (mv && mv.dst === src) continue;
				if (r.operand.kind === "reg") r.operand.name = src;
				else if (r.operand.kind === "mem") {
					if (r.operand.base === r.reg) r.operand.base = src;
					if (r.operand.offset?.kind === "reg" && r.operand.offset.name === r.reg) {
						r.operand.offset.name = src;
					}
				} else continue;
				changed = true;
			}
			if (changed) out = render(instr, indent);
		} else {
			out = substitute_shifted(text, copies);
		}
	}
	for (const d of defs) kill(copies, d);
	// A memory operand with writeback moves its base.
	for (const o of instr.operands) {
		if (o.kind === "mem" && o.writeback !== undefined) kill(copies, o.base);
	}
	const mv = mov_copy_operands(instr);
	if (
		mv &&
		/^x\d+$/.test(mv.dst) &&
		/^x\d+$/.test(mv.src) &&
		mv.dst !== "x30" &&
		mv.src !== "x30"
	) {
		copies.set(mv.dst, copies.get(mv.src) ?? mv.src);
	}
	return out;
}

/** Shifted- and extended-register ALU forms (`add x7, x9, x1, lsl #6`),
 *  which the structured renderer can't reproduce: every register after
 *  the destination is a read (all of them for the flag-only forms), so
 *  the x names there are substituted as text. */
const SHIFTED_ALU_RE = /^(\s*)(add|adds|sub|subs|and|ands|orr|eor|bic|orn|eon) (x\d+), ([^[/]*)$/;
/** A load or store of one register at a scaled address: only the address. */
const SCALED_MEM_RE = /^(\s*(?:ldr|str)[a-z]* [xwdsq]\w+, )\[(x\d+, x\d+, lsl #\d)\]$/;
const SHIFTED_CMP_RE = /^(\s*)(cmp|cmn|tst) ([^[/]*)$/;

function substitute_shifted(text: string, copies: Map<string, string>): string {
	const sub = (rest: string): string => rest.replace(/\bx\d+\b/g, (r) => copies.get(r) ?? r);
	const a = SHIFTED_ALU_RE.exec(text);
	if (a) return `${a[1]}${a[2]} ${a[3]}, ${sub(a[4])}`;
	const m = SCALED_MEM_RE.exec(text);
	if (m) return `${m[1]}[${sub(m[2])}]`;
	const c = SHIFTED_CMP_RE.exec(text);
	if (c) return `${c[1]}${c[2]} ${sub(c[3])}`;
	return text;
}

function propagate(lines: string[], start: number, end: number): boolean {
	const a = analyze_cfg(lines.slice(start, end).join("\n"));
	if (!a || a.blocks.length === 0) return false;
	const blocks = a.blocks;
	const preds: number[][] = blocks.map(() => []);
	blocks.forEach((b, i) => {
		for (const s of b.succ) preds[s].push(i);
	});
	const ins: Copies[] = blocks.map(() => null);
	const outs: Copies[] = blocks.map(() => null);
	ins[0] = new Map();
	const run = (bi: number, state: Map<string, string>, rewrite: boolean): void => {
		const b = blocks[bi];
		for (let i = b.start; i <= b.end; i++) {
			if (a.kind[i] !== "instr") continue;
			const nt = step(state, lines[start + i], start + i + 1, rewrite);
			if (rewrite) lines[start + i] = nt;
		}
	};
	let changed = true;
	let rounds = 0;
	while (changed) {
		if (++rounds > 50) return false;
		changed = false;
		for (let bi = 0; bi < blocks.length; bi++) {
			let inn: Copies = bi === 0 ? new Map() : null;
			if (bi !== 0) for (const p of preds[bi]) inn = meet(inn, outs[p]);
			// The entry block can also be a loop head: meet with its back edges.
			if (bi === 0) for (const p of preds[bi]) inn = meet(inn, outs[p]);
			ins[bi] = inn;
			if (inn === null) continue;
			const st = new Map(inn);
			run(bi, st, false);
			if (!same(outs[bi], st)) {
				outs[bi] = st;
				changed = true;
			}
		}
	}
	let any = false;
	for (let bi = 0; bi < blocks.length; bi++) {
		const inn = ins[bi];
		if (inn === null || inn.size === 0) continue;
		const before = lines.slice(start + blocks[bi].start, start + blocks[bi].end + 1).join("\n");
		run(bi, new Map(inn), true);
		const after = lines.slice(start + blocks[bi].start, start + blocks[bi].end + 1).join("\n");
		if (before !== after) any = true;
	}
	// Copies made and used inside one block are the coalescer's job; a
	// block entered with no copies still has its own, so run those too.
	for (let bi = 0; bi < blocks.length; bi++) {
		const inn = ins[bi];
		if (inn === null || inn.size !== 0) continue;
		const before = lines.slice(start + blocks[bi].start, start + blocks[bi].end + 1).join("\n");
		run(bi, new Map(), true);
		const after = lines.slice(start + blocks[bi].start, start + blocks[bi].end + 1).join("\n");
		if (before !== after) any = true;
	}
	return any;
}

export function global_copy_prop_lines(input: string[]): string[] {
	if (!enabled) return input;
	const lines = input.slice();
	let any = false;
	for (const [s, e] of function_ranges(lines)) {
		if (propagate(lines, s, e)) any = true;
	}
	return any ? lines : input;
}
