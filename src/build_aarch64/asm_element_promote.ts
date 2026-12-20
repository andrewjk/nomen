import { analyze_function_at_lines } from "./asm_cycle_dead_moves.ts";
import type { AsmInstruction } from "./asm_ir.ts";
import { exact_defs, live_before, reads_of, xw_live } from "./asm_liveness.ts";
import { CANDIDATES, code, find_loops, type Loop, sweep_dead } from "./asm_loop_carry.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Loop-invariant element promotion: an array element the loop reads and
 * writes at an address that does not change keeps its value in a register
 * for the whole loop, loaded once before it and stored once after it.
 *
 * The `loops` benchmark's kernel accumulates into one element per inner loop:
 *
 *     for j of 0..100000 { a.set(i, a.at(i) + (j as int32) % u) }
 *
 * Every iteration loads `a[i]`, adds, and stores it back, so the next
 * iteration's load waits on the store-to-load forwarding round trip. clang
 * keeps `a[i]` in a register instead (LICM + register promotion), and so
 * does this pass:
 *
 *     cmp x16, x0                       cmp x16, x0
 *     b.ge L.end                        b.ge L.end
 *   L.top:                              ldr w17, [x9, x15, lsl #2]
 *     lsl x1, x15, #2                 L.top:
 *     ldr w1, [x9, x1]          →       mov w1, w17
 *     …                                 …
 *     lsl x1, x15, #2                   mov w17, w2
 *     str w2, [x9, x1]                  add x16, x16, #1
 *     add x16, x16, #1                  cmp x16, x0
 *     cmp x16, x0                       b.lt L.top
 *     b.lt L.top                        str w17, [x9, x15, lsl #2]
 *   L.end:                            L.end:
 *
 * Shape: a rotated loop (asm_loop_carry's find_loops) — header label only
 * the back-edge jumps to, a straight-line body (no labels, branches,
 * calls or directives), a CONDITIONAL back-edge as its last instruction,
 * and a preheader that falls into the header.
 *
 * Soundness:
 * - Every memory access in the body is a load or store of one element M,
 *   all of the same width (32 or 64 bits), and there is at least one
 *   store. No other instruction in the body touches memory and there is
 *   no call, so nothing else can read or write M while the loop runs and
 *   no aliasing question arises.
 * - M's address is the same in every iteration: a base register the body
 *   never defines, plus either an immediate or an index register the body
 *   never defines, optionally shifted — directly (`[xB, xY, lsl #s]`) or
 *   through a body temp defined as `lsl xT, xY, #s` / `mov xT, xY`
 *   (`[xB, xT]`). The canonical (base, index, shift) triple must match
 *   across all accesses.
 * - The carry register C is caller-saved, never named by the body, and not
 *   live into the header, so only the inserted instructions read or write
 *   it. Loads become moves out of C with the load's own extension (`mov
 *   wD, wC` zero-extends like `ldr w`, `sxtw xD, wC` like `ldrsw`); stores
 *   become `mov wC, wS` / `mov xC, xS`, which keep exactly the bits the
 *   store would have written.
 * - The entry load sits right before the header: only the preheader's
 *   fall-through reaches it (the header label's only reference is the
 *   back-edge), after the entry test, and it reads the element the first
 *   iteration would. The sync store sits right after the back-edge, before
 *   any label, so only the loop's exit reaches it, and it writes C — the
 *   last value the loop stored, or the entry value — back to M. The base
 *   and index registers still hold their loop values there.
 * - The address temps left dead are removed by asm_loop_carry's exact-
 *   liveness sweep (pure register arithmetic only, inside the body).
 *
 * Kill-switch: `set_element_promote_enabled(false)`.
 */

let element_promote_on = true;

export function element_promote_enabled(): boolean {
	return element_promote_on;
}

export function set_element_promote_enabled(enabled: boolean): void {
	element_promote_on = enabled;
}

const CONDITIONAL_BACK_RE = /^b\.(?:eq|ne|hs|lo|cs|cc|mi|pl|vs|vc|hi|ls|ge|lt|gt|le) (\S+)$/;

/** A register's value inside the body: the invariant register it equals
 *  shifted left by `shift`, or null when unknown. */
interface Sym {
	reg: string;
	shift: number;
}

/** The element's canonical address: base + (index << shift) or base + imm. */
interface Addr {
	base: string;
	index: string | null;
	shift: number;
	imm: number;
}

type Kind = "ldr" | "ldrsw" | "str";

interface Access {
	line: number;
	kind: Kind;
	/** Data register as written (`w1`, `x2`, `wzr`). */
	reg: string;
	addr: Addr;
}

interface Plan {
	loop: Loop;
	accesses: Access[];
	addr: Addr;
	/** 4 or 8. */
	width: number;
	named: Set<string>;
	carry: string;
}

function regs_named(t: string): Set<string> {
	const out = new Set<string>();
	for (const m of t.matchAll(/\b[xw](\d+)\b/g)) out.add(`x${m[1]}`);
	return out;
}

function x_of(r: string): string {
	return /^w\d+$/.test(r) ? `x${r.slice(1)}` : r;
}

const MEM_RE =
	/^(ldr|ldrsw|str) ([xw](?:\d+|zr)), \[(x\d+)(?:, (?:#(\d+)|(x\d+)(?:, lsl #(\d))?))?\]$/;

function plan_loop(lines: string[], loop: Loop): Plan | null {
	const back = code(lines[loop.back]);
	if (!CONDITIONAL_BACK_RE.test(back)) return null;
	const named = new Set<string>();
	const defined = new Set<string>();
	const parsed: AsmInstruction[] = [];
	for (const k of loop.body) {
		const t = code(lines[k]);
		for (const r of regs_named(t)) named.add(r);
		const instr = parse_asm_instruction_shared(lines[k], k + 1);
		if (!instr) return null;
		parsed.push(instr);
		for (const d of exact_defs(instr)) defined.add(x_of(d));
		for (const o of instr.operands) {
			if (o.kind === "mem" && o.writeback !== undefined) defined.add(o.base);
		}
	}
	const sym = new Map<string, Sym>();
	const value = (r: string): Sym | null => {
		if (!defined.has(r)) return { reg: r, shift: 0 };
		return sym.get(r) ?? null;
	};
	const accesses: Access[] = [];
	for (let n = 0; n < loop.body.length; n++) {
		const k = loop.body[n];
		const t = code(lines[k]);
		const instr = parsed[n];
		const has_mem = instr.operands.some((o) => o.kind === "mem");
		if (has_mem) {
			const m = MEM_RE.exec(t);
			if (!m) return null;
			const [, op, reg, base, imm, idx, lsl] = m;
			if (defined.has(base)) return null;
			if (op !== "str" && reg.endsWith("zr")) return null;
			let addr: Addr;
			if (idx) {
				const v = value(idx);
				if (!v) return null;
				addr = { base, index: v.reg, shift: v.shift + Number(lsl ?? 0), imm: 0 };
			} else {
				addr = { base, index: null, shift: 0, imm: Number(imm ?? 0) };
			}
			accesses.push({ line: k, kind: op as Kind, reg, addr });
		}
		// The defs this instruction makes (after its own reads above).
		const lsl_m = /^lsl (x\d+), (x\d+), #(\d+)$/.exec(t);
		const mov_m = /^mov (x\d+), (x\d+)$/.exec(t);
		const defs = exact_defs(instr).map(x_of);
		if (lsl_m) {
			const v = value(lsl_m[2]);
			if (v) sym.set(lsl_m[1], { reg: v.reg, shift: v.shift + Number(lsl_m[3]) });
			else sym.delete(lsl_m[1]);
		} else if (mov_m) {
			const v = value(mov_m[2]);
			if (v) sym.set(mov_m[1], v);
			else sym.delete(mov_m[1]);
		} else {
			for (const d of defs) sym.delete(d);
		}
	}
	if (accesses.length === 0 || !accesses.some((a) => a.kind === "str")) return null;
	for (const a of accesses) {
		if (a.kind !== "str" || a.reg.endsWith("zr")) continue;
		const n = loop.body.indexOf(a.line);
		const width = a.reg[0] === "w" ? 4 : 8;
		const src = store_source(lines, loop.body, n, x_of(a.reg), width);
		a.reg = width === 4 ? `w${src.slice(1)}` : src;
	}

	const a0 = accesses[0].addr;
	const same = (a: Addr): boolean =>
		a.base === a0.base && a.index === a0.index && a.shift === a0.shift && a.imm === a0.imm;
	if (!accesses.every((a) => same(a.addr))) return null;
	// One width: a 64-bit access is an x register (ldrsw reads 4 bytes).
	const width_of = (a: Access): number => (a.kind === "ldrsw" || a.reg[0] === "w" ? 4 : 8);
	const width = width_of(accesses[0]);
	if (!accesses.every((a) => width_of(a) === width)) return null;
	if (width === 8 && accesses.some((a) => a.kind === "ldrsw")) return null;
	// The entry load and sync store need an encodable address form.
	if (a0.index !== null) {
		const log = width === 8 ? 3 : 2;
		if (a0.shift !== 0 && a0.shift !== log) return null;
		if (a0.base === a0.index) return null;
	} else if (a0.imm % width !== 0 || a0.imm > 4095 * width) {
		return null;
	}
	return { loop, accesses, addr: a0, width, named, carry: "" };
}

/** The register whose bits a store of `reg` (x view) writes, traced back
 *  through the copies feeding it inside the body: `mov xS, xA` keeps all
 *  bits, and for a 32-bit store `sxtw xS, wA` / `mov wS, wA` keep the low
 *  word. The source must not be redefined between its copy and the store.
 *  Storing the source instead leaves the copy chain dead for the sweep. */
function store_source(
	lines: string[],
	body: number[],
	n: number,
	reg: string,
	width: number,
): string {
	let cur = reg;
	let at = n;
	for (let hops = 0; hops < 8; hops++) {
		let def = -1;
		for (let k = at - 1; k >= 0; k--) {
			const instr = parse_asm_instruction_shared(lines[body[k]], body[k] + 1);
			if (instr && exact_defs(instr).some((d) => x_of(d) === cur)) {
				def = k;
				break;
			}
		}
		if (def < 0) return cur;
		const t = code(lines[body[def]]);
		const m =
			/^mov x(\d+), x(\d+)$/.exec(t) ??
			(width === 4 ? /^(?:sxtw x|mov w)(\d+), w(\d+)$/.exec(t) : null);
		if (!m || `x${m[1]}` !== cur) return cur;
		const src = `x${m[2]}`;
		// The source keeps its value from the copy down to the store.
		for (let k = def + 1; k < n; k++) {
			const instr = parse_asm_instruction_shared(lines[body[k]], body[k] + 1);
			if (!instr || exact_defs(instr).some((d) => x_of(d) === src)) return cur;
		}
		cur = src;
		at = def;
	}
	return cur;
}

/** Drop `sxtw xS, wS` lines in the promoted loop whose result only the
 *  carry's update `mov wC, wS` reads: that move keeps the low word, which
 *  the extension leaves unchanged. Every read of xS from the extension to
 *  the register's next definition — which must come later in the body, so
 *  the value dies inside the iteration — must be such a move. */
function drop_self_extensions(lines: string[], label: string, carry: string): string[] {
	const head = lines.findIndex((l) => code(l) === `${label}:`);
	if (head < 0) return lines;
	const body: number[] = [];
	for (let k = head + 1; k < lines.length; k++) {
		const t = code(lines[k]);
		// The plan's body had no live labels (find_loops), only the
		// unreferenced ones the scan skips.
		if (t === "" || t.endsWith(":")) continue;
		if (CONDITIONAL_BACK_RE.test(t)) break;
		body.push(k);
	}
	const cw = `w${carry.slice(1)}`;
	const drop = new Set<number>();
	for (let d = 0; d < body.length; d++) {
		const m = /^sxtw x(\d+), w(\d+)$/.exec(code(lines[body[d]]));
		if (!m || m[1] !== m[2]) continue;
		const xs = `x${m[1]}`;
		for (let k = d + 1; k < body.length; k++) {
			const t = code(lines[body[k]]);
			const instr = parse_asm_instruction_shared(lines[body[k]], body[k] + 1);
			if (!instr) break;
			const reads = reads_of(instr).some((r) => x_of(r) === xs);
			if (reads && t !== `mov ${cw}, w${m[1]}`) break;
			if (exact_defs(instr).some((r) => x_of(r) === xs)) {
				drop.add(body[d]);
				break;
			}
		}
	}
	return drop.size === 0 ? lines : lines.filter((_, k) => !drop.has(k));
}

function addr_text(a: Addr): string {
	if (a.index !== null) {
		return a.shift === 0 ? `[${a.base}, ${a.index}]` : `[${a.base}, ${a.index}, lsl #${a.shift}]`;
	}
	return a.imm === 0 ? `[${a.base}]` : `[${a.base}, #${a.imm}]`;
}

/** element promotion over lines: returns `input` itself when nothing changed. */
export function element_promote_lines(input: string[]): string[] {
	if (!element_promote_on) return input;
	const plans: Plan[] = [];
	for (const loop of find_loops(input)) {
		const plan = plan_loop(input, loop);
		if (!plan) continue;
		const fa = analyze_function_at_lines(input, loop.head);
		if (!fa) continue;
		let p = loop.head - 1;
		while (p >= 0 && code(input[p]) === "") p--;
		const f = p - fa.offset;
		if (f < 0 || fa.a.line_block[f] === undefined || fa.a.line_block[f] < 0) continue;
		const live = live_before(fa.a, fa.a.live_in, f);
		const carry = CANDIDATES.find(
			(r) =>
				!plan.named.has(r) && r !== plan.addr.base && r !== plan.addr.index && !xw_live(live, r),
		);
		if (!carry) continue;
		plans.push({ ...plan, carry });
	}
	if (plans.length === 0) return input;
	const insert_before = new Map<number, string[]>();
	const insert_after = new Map<number, string[]>();
	const replace = new Map<number, string>();
	for (const plan of plans) {
		const indent = input[plan.accesses[0].line].match(/^\s*/)?.[0] ?? "";
		const c = plan.width === 8 ? plan.carry : `w${plan.carry.slice(1)}`;
		const where = addr_text(plan.addr);
		insert_before.set(plan.loop.head, [`${indent}ldr ${c}, ${where}`]);
		for (const a of plan.accesses) {
			const r = a.reg;
			let text: string;
			if (a.kind === "str") {
				text = r === "wzr" || r === "xzr" ? `mov ${c}, #0` : `mov ${c}, ${r}`;
			} else if (a.kind === "ldrsw") {
				text = `sxtw ${r}, ${c}`;
			} else {
				text = `mov ${r}, ${c}`;
			}
			replace.set(a.line, `${indent}${text}`);
		}
		insert_after.set(plan.loop.back, [`${indent}str ${c}, ${where}`]);
	}
	let out: string[] = [];
	for (let i = 0; i < input.length; i++) {
		const before = insert_before.get(i);
		if (before) out.push(...before);
		out.push(replace.get(i) ?? input[i]);
		const after = insert_after.get(i);
		if (after) out.push(...after);
	}
	for (const plan of plans) {
		out = sweep_dead(out, plan.loop.label);
		if (plan.width === 4) out = drop_self_extensions(out, plan.loop.label, plan.carry);
	}
	return out;
}
