/**
 * Address-arithmetic folds into load/store addressing modes.
 *
 * The emitters compute an element or field address into a register and
 * then access through it with a zero offset:
 *
 *     add x0, x19, #40          ; &self.values (a Buffer field)
 *     ldr x0, [x0, #8]          ; .data
 *
 *     lsl x1, x24, #3           ; i * 8
 *     add x0, x0, x1            ; data + i * 8
 *     ldr x0, [x0]              ; data[i]
 *
 * AArch64 addressing does both in the access itself:
 *
 *     ldr x0, [x19, #48]
 *     ldr x0, [x0, x24, lsl #3]
 *
 * Form A (`add xA, xB, #k1` … an access `[xA, #k2]`; a `mov xA, xB` is the
 * k1 = 0 case): a load into xA kills the add's result there; any other
 * load or store needs xA dead after it (exact liveness). The instructions
 * between (a short straight-line run) must not touch xA or redefine xB. The folded offset
 * must encode (scaled unsigned, or the unscaled `ldur` range for x/w).
 *
 * Form B (`lsl xT, xI, #s` + `add xA, xB, xT` + an access `[xA]`,
 * consecutive): the shift must match the access width. The add goes when
 * xA is dead after the access (or a load redefines it), and the lsl when
 * xT is dead after the add — by exact CFG liveness.
 *
 * Kill-switch: `set_addr_fold_enabled(false)`.
 */

import { join_lines, lines_include, split_lines } from "../build_common/asm_lines.ts";
import {
	analyze_function_at_lines,
	function_chunk_start,
	type Analysis,
} from "./asm_cycle_dead_moves.ts";
import { live_before, xw_live } from "./asm_liveness.ts";

let addr_fold_on = true;

export function addr_fold_enabled(): boolean {
	return addr_fold_on;
}

export function set_addr_fold_enabled(enabled: boolean): void {
	addr_fold_on = enabled;
}

const ADD_IMM_RE = /^(\s*)add (x\d+), (x\d+), #(\d+)\s*$/;
// A register copy is Form A's `add xA, xB, #0` (a headerless Box wrapper's
// `__value` hop is one: `mov x0, x19` then `str x2, [x0, #8]`).
const MOV_REG_RE = /^(\s*)mov (x\d+), (x\d+)\s*$/;
const LSL_RE = /^\s*lsl (x\d+), (x\d+), #(\d+)\s*$/;
const ADD_REG_RE = /^\s*add (x\d+), (x\d+), (x\d+)\s*$/;
// A plain access through a register base with an optional immediate.
const ACCESS_RE =
	/^(\s*)(ldr|ldrb|ldrh|ldrsw|ldrsb|ldrsh|str|strb|strh) ([xwds]\d+), \[(x\d+)(?:, #(-?\d+))?\]\s*$/;
const LABEL_RE = /^(?:[A-Za-z_.$][\w.$]*|\d+):/;

/** Bytes the access moves (its natural scale). */
function access_bytes(op: string, reg: string): number {
	if (op === "ldrb" || op === "strb" || op === "ldrsb") return 1;
	if (op === "ldrh" || op === "strh" || op === "ldrsh") return 2;
	if (op === "ldrsw") return 4;
	if (/^[xd]/.test(reg)) return 8;
	return 4;
}

function next_code(lines: string[], from: number): number {
	let k = from;
	while (k < lines.length) {
		const t = lines[k].trim();
		if (t !== "" && !t.startsWith("//")) return k;
		k++;
	}
	return -1;
}

function mentions(line: string, reg: string): boolean {
	return new RegExp(`\\b[xw]${reg.slice(1)}\\b`).test(line);
}

/** Whether `line` may write `reg` (any view): conservatively, a mention in
 *  the destination position or any write-back/pair/call/flow. */
function may_write(line: string, reg: string): boolean {
	const t = line.trim();
	if (/^(bl|blr|svc)\b/.test(t)) return true;
	const m = /^\w[\w.]*\s+([xw]\d+)/.exec(t);
	if (
		m &&
		m[1].slice(1) === reg.slice(1) &&
		!/^(str|strb|strh|stur|stp|cmp|cmn|tst|ccmp|ccmn)\b/.test(t)
	) {
		return true;
	}
	if (/^ldp\b/.test(t) && mentions(t.split("[")[0], reg)) return true;
	if (/!$|\], #/.test(t) && mentions(t, reg)) return true;
	return false;
}

// Instructions that write their first operand outright, with no
// write-back: a full (x) or zero-extending (w) definition.
const PLAIN_DEF_RE =
	/^\s*(ldr|ldrb|ldrh|ldrsw|ldrsb|ldrsh|ldur|mov|movz|movn|add|sub|and|orr|eor|lsl|lsr|asr|mul|madd|adrp|adr|csel|cset) ([xw])(\d+), (.*)$/;

/** Whether `line` defines `reg` without reading it first. */
function overwrites_unread(line: string, reg: string): boolean {
	const m = PLAIN_DEF_RE.exec(line);
	if (!m || m[3] !== reg.slice(1)) return false;
	const rest = m[4];
	if (/!\s*$|\], #/.test(rest)) return false;
	return !mentions(rest, reg);
}

function offset_ok(bytes: number, k: number, op: string): boolean {
	if (k >= 0 && k % bytes === 0 && k / bytes < 4096) return true;
	// Unscaled form (ldur/stur) for a misaligned or small negative offset.
	return k >= -256 && k <= 255 && !op.startsWith("ldrs");
}

function render_access(
	indent: string,
	op: string,
	reg: string,
	base: string,
	k: number,
	bytes: number,
): string {
	if (k >= 0 && k % bytes === 0 && k / bytes < 4096) {
		return k === 0 ? `${indent}${op} ${reg}, [${base}]` : `${indent}${op} ${reg}, [${base}, #${k}]`;
	}
	const u = op.replace(/^ldr/, "ldur").replace(/^str/, "stur");
	return `${indent}${u} ${reg}, [${base}, #${k}]`;
}

export function fold_address_arithmetic(code: string): string {
	return join_lines(fold_address_arithmetic_lines(split_lines(code)));
}

/** fold_address_arithmetic over lines: returns `input` itself when nothing changed. */
export function fold_address_arithmetic_lines(input: string[]): string[] {
	if (!addr_fold_on) return input;
	if (!lines_include(input, "add x") && !lines_include(input, "mov x")) return input;
	const lines = input.slice();
	let changed = false;
	const chunk_memo = new Map<number, { a: Analysis; offset: number } | null>();
	// Liveness is computed on the INPUT text: every rewrite here only
	// removes reads of the folded registers, so "dead after" on the input
	// stays true on the output.
	const dead_after = (idx: number, reg: string): boolean => {
		const chunk = function_chunk_start(input, idx);
		let entry = chunk_memo.get(chunk);
		if (entry === undefined) {
			entry = analyze_function_at_lines(input, idx);
			chunk_memo.set(chunk, entry);
		}
		if (!entry) return false;
		const f = idx - entry.offset;
		if ((entry.a.line_block[f] ?? -1) < 0) return false;
		return !xw_live(live_before(entry.a, entry.a.live_in, f), reg);
	};

	for (let i = 0; i < lines.length; i++) {
		const t = lines[i];
		// Form B: lsl + add + [xA].
		const lm = LSL_RE.exec(t);
		if (lm) {
			const [, xT, xI, sh] = lm;
			// `lsl x1, x1, #3` overwrote the index: nothing left to scale.
			if (xT === xI) continue;
			const j = next_code(lines, i + 1);
			if (j < 0) continue;
			const am = ADD_REG_RE.exec(lines[j]);
			if (!am) continue;
			const [, xA, s1, s2] = am;
			let xB: string | undefined;
			if (s2 === xT && s1 !== xT) xB = s1;
			if (s1 === xT && s2 !== xT) xB = s2;
			if (!xB) continue;
			if (xA === xI) continue; // the access needs xI after the add
			const k = next_code(lines, j + 1);
			if (k < 0) continue;
			const m = ACCESS_RE.exec(lines[k]);
			if (!m) continue;
			const [, indent, op, reg, base, off] = m;
			if (base !== xA || (off !== undefined && off !== "0")) continue;
			const bytes = access_bytes(op, reg);
			if (Number(sh) !== Math.log2(bytes) && Number(sh) !== 0) continue;
			if (Number(sh) === 0 && bytes !== 1) continue;
			const is_load = op.startsWith("ldr");
			// A store reads its data register: it must not be xA (the add's
			// result) or xT once those are folded away.
			if (!is_load && (reg.slice(1) === xA.slice(1) || reg.slice(1) === xT.slice(1))) continue;
			const xa_dies = (is_load && reg.slice(1) === xA.slice(1)) || dead_after(k, xA);
			if (!xa_dies) continue;
			const lsl_text = sh === "0" ? `[${xB}, ${xI}]` : `[${xB}, ${xI}, lsl #${sh}]`;
			lines[k] = `${indent}${op} ${reg}, ${lsl_text}`;
			lines[j] = "";
			if (xT !== xB && xT !== xI && dead_after(j, xT)) lines[i] = "";
			changed = true;
			i = k;
			continue;
		}
		// Form A: add #k1 … ldr xA, [xA, #k2].
		const mv = ADD_IMM_RE.exec(t) ? undefined : MOV_REG_RE.exec(t);
		const m = ADD_IMM_RE.exec(t) ?? (mv ? [mv[0], mv[1], mv[2], mv[3], "0"] : null);
		if (!m) continue;
		const [, , xA, xB, k1s] = m;
		// An address the next instruction overwrites without reading
		// (`add x0, x29, #16` then `ldr x0, [x29, #16]`) is dead outright.
		const n = next_code(lines, i + 1);
		if (n >= 0 && xA !== xB && overwrites_unread(lines[n], xA)) {
			lines[i] = "";
			changed = true;
			continue;
		}
		if (xB === "sp" || xA === xB || xB === "x29") continue;
		let k = i + 1;
		let steps = 0;
		let done = false;
		while (k < lines.length && steps < 4 && !done) {
			const s = lines[k].trim();
			if (s === "" || s.startsWith("//")) {
				k++;
				continue;
			}
			if (LABEL_RE.test(s) || s.startsWith(".") || /^(b|br|ret|cbz|cbnz|tbz|tbnz)\b|^b\./.test(s)) {
				break;
			}
			const am = ACCESS_RE.exec(lines[k]);
			// The access through xA: a load that overwrites xA kills it on the
			// spot; any other access needs xA dead after it (a store must not
			// store xA itself).
			const through =
				am &&
				am[4] === xA &&
				((am[2].startsWith("ldr") && am[3].slice(1) === xA.slice(1)) ||
					(am[3].slice(1) !== xA.slice(1) && dead_after(k, xA)));
			if (am && through) {
				const [, indent, op, reg, , off] = am;
				const k2 = off === undefined ? 0 : Number(off);
				const total = Number(k1s) + k2;
				const bytes = access_bytes(op, reg);
				if (offset_ok(bytes, total, op)) {
					lines[k] = render_access(indent, op, reg, xB, total, bytes);
					lines[i] = "";
					changed = true;
				}
				done = true;
				break;
			}
			if (mentions(s, xA) || may_write(s, xB)) break;
			steps++;
			k++;
		}
	}
	return changed ? lines : input;
}
