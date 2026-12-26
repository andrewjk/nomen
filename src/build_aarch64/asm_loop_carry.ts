import { line_ends_straight_line } from "./asm_classify.ts";
import { analyze_function_at_lines } from "./asm_cycle_dead_moves.ts";
import type { AsmInstruction } from "./asm_ir.ts";
import { exact_defs, live_before, xw_live } from "./asm_liveness.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Loop-carried store forwarding: a load of the element the previous
 * iteration stored takes the stored value from a register.
 *
 * A dynamic-programming row (`curr.set(i, best)`, then `curr.at(i - 1)` on
 * the next cell) stores each element and reads it straight back one
 * iteration later. The reload sits on the loop's critical path: the next
 * cell cannot start its minimum until the store-to-load round trip
 * completes. clang keeps the value in a register instead, and so does this
 * pass:
 *
 *     cmp x15, x24                        cmp x15, x24
 *     b.ge L.end                          b.ge L.end
 *   L.top:                                add x16, x13, x15, lsl #3
 *     …                                   ldr x16, [x16]          ; once
 *     sub x0, x15, #1               →   L.top:
 *     add x9, x13, #8                     …
 *     ldr x0, [x9, x0, lsl #3]            mov x0, x16
 *     …                                   …
 *     add x9, x13, #8                     add x9, x13, #8
 *     str x23, [x9, x15, lsl #3]          str x23, [x9, x15, lsl #3]
 *     add x15, x15, #1                    mov x16, x23
 *     cmp x15, x24                        add x15, x15, #1
 *     b.lt L.top                          cmp x15, x24
 *                                         b.lt L.top
 *
 * and the address arithmetic only the load used goes with it.
 *
 * Shape: a rotated loop — header label, a straight-line body (no labels,
 * branches, calls or directives) and a conditional or unconditional
 * back-edge to the header as the body's last instruction. Every value is
 * tracked as `entry register + constant` through `add`/`sub` immediates
 * and `mov`; anything else defines an opaque value.
 *
 * Soundness:
 * - The induction register has exactly one definition in the body,
 *   `add xI, xI, #1`, so each iteration sees the previous one's value plus
 *   one.
 * - The store's and the load's bases are the same body-invariant register
 *   (never defined in the body) plus constants, and both indexes are the
 *   induction plus constants, scaled by 8. The load's byte address in
 *   iteration n + 1 equals the store's in iteration n exactly when its
 *   constant offset is 8 lower (one element back, the induction one
 *   higher).
 * - The store is the only instruction in the body that writes memory, and
 *   the load comes before it. So between the store of iteration n and the
 *   load of iteration n + 1 nothing writes memory, and the register still
 *   holds what was stored.
 * - The first iteration's value is loaded once before the header. Only
 *   the back-edge jumps to the header, so that load runs exactly on loop
 *   entry, after the entry test, and reads the address the first
 *   iteration's load would (nothing in the body writes memory before it).
 * - The carry register is a caller-saved register the body never names
 *   and that is not live into the header (from either side of the entry
 *   test), so nothing reads its old value and only the inserted moves
 *   write it. The body holds no call, which is what could clobber it
 *   behind the code's back.
 * - The address arithmetic left dead is removed by exact CFG liveness:
 *   only pure register arithmetic whose result is dead, inside the body.
 *
 * Kill-switch: `set_loop_carry_enabled(false)`.
 */

let loop_carry_on = true;

export function loop_carry_enabled(): boolean {
	return loop_carry_on;
}

export function set_loop_carry_enabled(enabled: boolean): void {
	loop_carry_on = enabled;
}

const LABEL_RE = /^([A-Za-z_.$][\w.$]*|\d+):$/;
const BACK_RE = /^b(?:\.(?:eq|ne|hs|lo|cs|cc|mi|pl|vs|vc|hi|ls|ge|lt|gt|le))? (\S+)$/;
const ADD_SUB_IMM_RE = /^(add|sub) (x\d+), (x\d+), #(\d+)$/;
const MOV_RE = /^mov (x\d+), (x\d+)$/;
const INDEXED_RE = /^(ldr|str) (x\d+), \[(x\d+), (x\d+), lsl #3\]$/;
/** Pure register arithmetic the dead-code sweep may remove. */
const PURE_RE =
	/^(?:add|sub|mov|orr|and|eor|lsl|lsr|asr|madd|msub|mul|sxtw|sxth|sxtb|uxth|uxtb) ([xw]\d+),/;
/** Carry register candidates: caller-saved, the scratch pair first, never
 *  x18 (the platform register). */
export const CANDIDATES = [
	"x16",
	"x17",
	"x15",
	"x14",
	"x13",
	"x12",
	"x11",
	"x10",
	"x9",
	"x8",
	"x7",
	"x6",
	"x5",
	"x4",
	"x3",
	"x2",
	"x1",
];

interface Sym {
	/** Entry register (value at the top of the iteration), or null when opaque. */
	reg: string | null;
	off: number;
}

export function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

function regs_named(t: string): Set<string> {
	const out = new Set<string>();
	for (const m of t.matchAll(/\b[xw](\d+)\b/g)) out.add(`x${m[1]}`);
	return out;
}

export interface Loop {
	head: number;
	label: string;
	back: number;
	body: number[];
}

/** Every rotated straight-line loop: header label, body, back-edge. */
export function find_loops(lines: string[]): Loop[] {
	const refs = new Map<string, number>();
	for (const line of lines) {
		const t = code(line);
		if (t === "" || LABEL_RE.test(t)) continue;
		for (const m of t.matchAll(/[A-Za-z_.$][\w.$]*/g)) {
			refs.set(m[0], (refs.get(m[0]) ?? 0) + 1);
		}
	}
	const out: Loop[] = [];
	for (let h = 0; h < lines.length; h++) {
		const lm = LABEL_RE.exec(code(lines[h]));
		if (!lm) continue;
		const label = lm[1];
		if (refs.get(label) !== 1) continue;
		const body: number[] = [];
		let back = -1;
		for (let k = h + 1; k < lines.length && body.length < 200; k++) {
			const t = code(lines[k]);
			if (t === "") continue;
			// A label nothing jumps to (branch_cinc leaves its join labels)
			// does not split the body. A numeric local label (`1:`) is
			// referenced as `1f` / `1b`, which the name scan cannot see:
			// it always counts as referenced.
			const inner = LABEL_RE.exec(t);
			if (inner && !/^\d+$/.test(inner[1]) && !refs.has(inner[1])) continue;
			if (inner || t.startsWith(".")) break;
			const b = BACK_RE.exec(t);
			if (b) {
				if (b[1] === label) back = k;
				break;
			}
			if (line_ends_straight_line(t)) break;
			body.push(k);
		}
		if (back < 0 || body.length === 0) continue;
		// The header is reached by fall-through from the line above, which
		// must not be an unconditional transfer (else the preheader is dead).
		let p = h - 1;
		while (p >= 0 && code(lines[p]) === "") p--;
		if (p < 0) continue;
		const above = code(lines[p]);
		if (/^(?:b|br|ret)(?: |$)/.test(above)) continue;
		out.push({ head: h, label, back, body });
	}
	return out;
}

interface Plan {
	loop: Loop;
	loads: number[];
	store: number;
	stored: string;
	base: string;
	/** Byte offset of the first iteration's load from `base + 8 * induction`. */
	entry_off: number;
	induction: string;
	/** Every register the body names (x view). */
	named: Set<string>;
	/** The chosen carry register. */
	carry: string;
}

function plan_loop(lines: string[], loop: Loop): Plan | null {
	const sym = new Map<string, Sym>();
	const get = (r: string): Sym => sym.get(r) ?? { reg: r, off: 0 };
	const defined = new Set<string>();
	const defs_count = new Map<string, number>();
	const increments = new Set<string>();
	const stores: number[] = [];
	const loads: { line: number; base: Sym; index: Sym }[] = [];
	const named = new Set<string>();
	let store_info: { line: number; base: Sym; index: Sym; value: string } | null = null;
	for (const k of loop.body) {
		const t = code(lines[k]);
		for (const r of regs_named(t)) named.add(r);
		const instr = parse_asm_instruction_shared(lines[k], k + 1);
		if (!instr) return null;
		const ix = INDEXED_RE.exec(t);
		if (ix) {
			const entry = { line: k, base: get(ix[3]), index: get(ix[4]) };
			if (ix[1] === "str") {
				stores.push(k);
				store_info = { ...entry, value: ix[2] };
			} else if (stores.length === 0) {
				loads.push(entry);
			}
		} else if (writes_memory(instr)) {
			return null;
		}
		const defs = exact_defs(instr).map((d) => `x${d.slice(1)}`);
		for (const d of defs) {
			defined.add(d);
			defs_count.set(d, (defs_count.get(d) ?? 0) + 1);
		}
		const as = ADD_SUB_IMM_RE.exec(t);
		const mv = as ? null : MOV_RE.exec(t);
		if (as) {
			const src = get(as[3]);
			const n = Number(as[4]) * (as[1] === "add" ? 1 : -1);
			if (as[2] === as[3] && as[1] === "add" && as[4] === "1") increments.add(as[2]);
			sym.set(as[2], src.reg === null ? { reg: null, off: 0 } : { reg: src.reg, off: src.off + n });
		} else if (mv) {
			sym.set(mv[1], get(mv[2]));
		} else {
			for (const d of defs) sym.set(d, { reg: null, off: 0 });
		}
	}
	if (stores.length !== 1 || !store_info) return null;
	const s = store_info;
	const induction = s.index.reg;
	if (induction === null || !increments.has(induction)) return null;
	if (defs_count.get(induction) !== 1) return null;
	if (s.base.reg === null || defined.has(s.base.reg)) return null;
	const store_off = s.base.off + 8 * s.index.off;
	const matched = loads.filter(
		(l) =>
			l.base.reg === s.base.reg &&
			l.index.reg === induction &&
			l.base.off + 8 * l.index.off + 8 === store_off,
	);
	if (matched.length === 0) return null;
	return {
		loop,
		loads: matched.map((l) => l.line),
		store: s.line,
		stored: s.value,
		base: s.base.reg,
		entry_off: store_off - 8,
		induction,
		named,
		carry: "",
	};
}

export function writes_memory(instr: AsmInstruction): boolean {
	return /^(?:st|swp|cas|ldadd|ldclr|ldeor|ldset|prfm|dc)/.test(instr.op);
}

/** loop_carry over lines: returns `input` itself when nothing changed. */
export function loop_carry_lines(input: string[]): string[] {
	if (!loop_carry_on) return input;
	let any = false;
	for (const line of input) {
		if (line.includes("lsl #3]") && line.includes("str x")) {
			any = true;
			break;
		}
	}
	if (!any) return input;
	const plans: Plan[] = [];
	for (const loop of find_loops(input)) {
		const plan = plan_loop(input, loop);
		if (!plan) continue;
		if (plan.entry_off < -256 || plan.entry_off > 32760 || plan.entry_off % 8 !== 0) continue;
		// x16 and x17 must be dead into the header (the body never names
		// them, so live there means live after the loop).
		const fa = analyze_function_at_lines(input, loop.head);
		if (!fa) continue;
		let p = loop.head - 1;
		while (p >= 0 && code(input[p]) === "") p--;
		const f = p - fa.offset;
		if (f < 0 || fa.a.line_block[f] === undefined || fa.a.line_block[f] < 0) continue;
		const live = live_before(fa.a, fa.a.live_in, f);
		const carry = CANDIDATES.find(
			(r) => !plan.named.has(r) && r !== plan.base && r !== plan.induction && !xw_live(live, r),
		);
		if (!carry) continue;
		plans.push({ ...plan, carry });
	}
	if (plans.length === 0) return input;
	const insert_before = new Map<number, string[]>();
	const insert_after = new Map<number, string[]>();
	const replace = new Map<number, string>();
	for (const plan of plans) {
		const indent = input[plan.store].match(/^\s*/)?.[0] ?? "";
		insert_before.set(plan.loop.head, [
			`${indent}add ${plan.carry}, ${plan.base}, ${plan.induction}, lsl #3`,
			`${indent}${plan.entry_off < 0 ? "ldur" : "ldr"} ${plan.carry}, [${plan.carry}${plan.entry_off ? `, #${plan.entry_off}` : ""}]`,
		]);
		for (const l of plan.loads) {
			const dest = INDEXED_RE.exec(code(input[l]))![2];
			replace.set(l, `${indent}mov ${dest}, ${plan.carry}`);
		}
		insert_after.set(plan.store, [`${indent}mov ${plan.carry}, ${plan.stored}`]);
	}
	let out: string[] = [];
	for (let i = 0; i < input.length; i++) {
		const before = insert_before.get(i);
		if (before) out.push(...before);
		out.push(replace.get(i) ?? input[i]);
		const after = insert_after.get(i);
		if (after) out.push(...after);
	}
	for (const plan of plans) out = sweep_dead(out, plan.loop.label);
	return out;
}

/** Remove pure arithmetic whose result is dead from the loop headed by
 *  `label`, to a fixpoint. */
export function sweep_dead(lines: string[], label: string): string[] {
	for (let round = 0; round < 8; round++) {
		const head = lines.findIndex((l) => code(l) === `${label}:`);
		if (head < 0) return lines;
		const fa = analyze_function_at_lines(lines, head);
		if (!fa) return lines;
		const drop = new Set<number>();
		for (let k = head + 1; k < lines.length; k++) {
			const t = code(lines[k]);
			if (t === "") continue;
			if (BACK_RE.test(t)) break;
			const m = PURE_RE.exec(t);
			if (!m || t.includes("sp")) continue;
			const f = k - fa.offset;
			if (fa.a.line_block[f] === undefined || fa.a.line_block[f] < 0) continue;
			const live = live_before(fa.a, fa.a.live_in, f);
			if (!xw_live(live, `x${m[1].slice(1)}`)) drop.add(k);
		}
		if (drop.size === 0) return lines;
		lines = lines.filter((_, k) => !drop.has(k));
	}
	return lines;
}
