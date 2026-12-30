import { analyze_cfg, function_chunk_bounds, live_after_lines } from "./asm_cycle_dead_moves.ts";
import { call_free_loops, type Range } from "./asm_field_licm.ts";
import { exact_defs, live_before, reads_of, xw_live } from "./asm_liveness.ts";
import { CANDIDATES, code } from "./asm_loop_carry.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Integer sums in a loop, regrouped around what the loop already holds.
 *
 * Source spells an index or a denominator out term by term, and most of the
 * terms don't change from one iteration to the next:
 *
 *     a1 = a1 + … / ((t + s + 1 + c + e) as float)          // s = i + j
 *     a2 = a2 + … / ((t1 + s + 2 + c + e + e) as float)
 *
 *     add x12, x27, x25                  add x13, x27, x23     ; before the
 *     add x13, x12, #1                   add x13, x13, #1      ; loop
 *     add x15, x24, x13            →     …
 *     add x0, x15, x26                   add x0, x0, x25
 *     add x0, x0, x23                    add x0, x0, x13
 *     scvtf d18, x0                      scvtf d18, x0
 *
 * Every integer register in the body is tracked as a sum: constants and
 * multiples of the values registers had at the top of the iteration, and of
 * what loads and other operations made. The additions, copies and constant
 * shifts all go; where another instruction reads a register, its sum is
 * rebuilt there from the nearest value still held, in as few additions as it
 * takes. The part of the difference made of registers the loop never writes
 * is added up once, before the loop. The registers the loop carries are
 * brought up to date at the bottom, ahead of the closing compare.
 *
 * Taken when it saves at least two instructions an iteration.
 *
 * Soundness:
 * - Addition wraps, so regrouping it gives the same 64 bits.
 * - The body is one straight line with no call: labels in it are not jumped
 *   to, and the only way out is the branch at the bottom.
 * - What each register holds in the new body is tracked line by line, and
 *   every instruction kept is checked to read registers holding exactly the
 *   sums it read before. The registers the loop needs next time round, or
 *   that are live after it, are checked the same way at the bottom. When a
 *   value can't be rebuilt from what is held, the loop stays as it was.
 * - The sums made before the loop go to caller-saved registers, or ones only
 *   the old body used, that hold nothing on the way in or out.
 * - `add`, `sub`, `lsl` and `mov` leave the flags alone, so new ones may sit
 *   between a compare and its reader.
 *
 * Kill-switch: `set_linear_sums_enabled(false)`.
 */

let linear_sums_on = true;

export function linear_sums_enabled(): boolean {
	return linear_sums_on;
}

export function set_linear_sums_enabled(enabled: boolean): void {
	linear_sums_on = enabled;
}

const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
const X_RE = /^x(?:[0-9]|1[0-7]|19|2[0-8])$/;
/** Ops that read what they write, or write a register the sums don't see. */
const REFUSED_RE =
	/^(?:movk|bfi|bfxil|bfc|svc|adds|subs|ldadd\w*|swp\w*|cas\w*|ld\w*xr\w*) |\]!|\], #|\], x/;
const COMPARE_RE = /^(?:cmp|cmn|tst|fcmp) /;
/** Constants past this make the bookkeeping inexact. */
const LIMIT = 2 ** 40;

/** Constant plus multiples of named values. */
interface Sum {
	add: number;
	of: Map<string, number>;
}

class Refused extends Error {}

function refuse(): never {
	throw new Refused();
}

const constant = (add: number): Sum => ({ add, of: new Map() });
const value = (name: string): Sum => ({ add: 0, of: new Map([[name, 1]]) });

/** a + by·b. */
function plus(a: Sum, b: Sum, by: number): Sum {
	const of = new Map(a.of);
	for (const [k, n] of b.of) {
		const m = (of.get(k) ?? 0) + n * by;
		if (Math.abs(m) > LIMIT) refuse();
		if (m === 0) of.delete(k);
		else of.set(k, m);
	}
	const add = a.add + b.add * by;
	if (Math.abs(add) > LIMIT) refuse();
	return { add, of };
}

function same(a: Sum | undefined, b: Sum): boolean {
	if (!a || a.add !== b.add || a.of.size !== b.of.size) return false;
	for (const [k, n] of b.of) if (a.of.get(k) !== n) return false;
	return true;
}

const key_of = (s: Sum): string =>
	`${s.add};${[...s.of]
		.sort(([a], [b]) => (a < b ? -1 : 1))
		.map(([k, n]) => `${n}*${k}`)
		.join(";")}`;

/** log2 of |n| when that's a whole number an `add` can shift by. */
function shift_of(n: number): number | null {
	const k = Math.log2(Math.abs(n));
	return Number.isInteger(k) && k <= 40 ? k : null;
}

const shifted = (reg: string, k: number): string => (k === 0 ? reg : `${reg}, lsl #${k}`);

/** What a line adds up, or null when it's any other instruction. */
function sum_of(line: string, read: (r: string) => Sum): { to: string; sum: Sum } | null {
	const m =
		/^(mov|add|sub|lsl) (x\d+), (x\d+|xzr|#-?\d+)(?:, (x\d+|xzr|#\d+)(?:, lsl #(\d+))?)?$/.exec(
			line,
		);
	if (!m || !X_RE.test(m[2])) return null;
	const at = (o: string): Sum => {
		if (o === "xzr") return constant(0);
		return o[0] === "#" ? constant(Number(o.slice(1))) : read(o);
	};
	const [, op, to, a, b, k] = m;
	if (op === "mov") return b === undefined ? { to, sum: at(a) } : null;
	if (b === undefined || a[0] === "#") return null;
	if (op === "lsl") {
		if (b[0] !== "#" || Number(b.slice(1)) > 40) return null;
		return { to, sum: plus(constant(0), at(a), 2 ** Number(b.slice(1))) };
	}
	const by = (op === "add" ? 1 : -1) * 2 ** Number(k ?? 0);
	if (Math.abs(by) > LIMIT) return null;
	return { to, sum: plus(at(a), at(b), by) };
}

/** Instructions that leave `sum`, over registers, in `to`. */
function add_up(sum: Sum, to: string): string[] {
	const out: string[] = [];
	const terms: [string, number][] = [];
	for (const [reg, n] of sum.of) {
		// 6x = 4x + 2x, 7x = 8x - x.
		let left = Math.abs(n);
		for (let k = 0; left > 0; k++, left = Math.floor(left / 2)) {
			if (left % 2 === 0) continue;
			const down = left % 4 === 3;
			terms.push([reg, (down ? -1 : 1) * Math.sign(n) * 2 ** k]);
			if (down) left += 1;
		}
	}
	terms.sort((a, b) => Number(b[1] === 1) - Number(a[1] === 1) || b[1] - a[1]);
	let from = "";
	for (const [reg, n] of terms) {
		const k = shift_of(n) ?? refuse();
		if (from === "" && n === 1) {
			from = reg;
			continue;
		}
		if (from === "" && n > 0) out.push(`lsl ${to}, ${reg}, #${k}`);
		else out.push(`${n > 0 ? "add" : "sub"} ${to}, ${from || "xzr"}, ${shifted(reg, k)}`);
		from = to;
	}
	const c = Math.abs(sum.add);
	if (c > 4095) refuse();
	if (from === "") out.push(`mov ${to}, #${sum.add}`);
	else if (c > 0 || from !== to) {
		out.push(c > 0 ? `${sum.add > 0 ? "add" : "sub"} ${to}, ${from}, #${c}` : `mov ${to}, ${from}`);
	}
	return out;
}

/** The new body as it is written, with what each register holds. */
class Writer {
	out: string[] = [];
	holds = new Map<string, Sum>();
	/** Sums made before the loop, by key: `%0`, `%1`, … until registers are
	 *  picked. */
	early = new Map<string, { sum: Sum; name: string }>();
	/** Instructions added, copies left out. */
	cost = 0;

	constructor(readonly written: Set<string>) {}

	/** The register that holds exactly the value `name`. */
	where(name: string): string | null {
		const wanted = value(name);
		for (const [r, s] of this.holds) if (same(s, wanted)) return r;
		return null;
	}

	/** Leave `sum` in `to`. */
	make(to: string, sum: Sum): void {
		if (same(this.holds.get(to), sum)) return;
		let best: { cost: number; lines: string[]; fixed: Sum | null } | null = null;
		const consider = (from: string | null, held: Sum): void => {
			const diff = plus(sum, held, -1);
			const fixed = constant(diff.add);
			const steps: [string, number][] = [];
			for (const [name, n] of diff.of) {
				if (!name.startsWith("%") && !this.written.has(name)) {
					fixed.of.set(name, n);
					continue;
				}
				const reg = this.where(name);
				if (reg === null || shift_of(n) === null) return;
				steps.push([reg, n]);
			}
			// One register the loop leaves alone needs no early sum.
			if (fixed.of.size === 1 && fixed.add === 0) {
				const [name, n] = [...fixed.of][0];
				if (shift_of(n) !== null) {
					steps.push([name, n]);
					fixed.of.clear();
				}
			}
			const plain = fixed.of.size === 0 && Math.abs(fixed.add) <= 4095;
			// What `to` holds now has to be read by the first step.
			steps.sort((a, b) => Number(b[0] === to) - Number(a[0] === to));
			if (from === null && steps[0]?.[0] !== to) steps.sort((a, b) => b[1] - a[1]);
			const lines: string[] = [];
			let at = from;
			for (const [reg, n] of steps) {
				if (lines.length > 0 && reg === to) return;
				const k = shift_of(n)!;
				if (at === null && n > 0) lines.push(k ? `lsl ${to}, ${reg}, #${k}` : `mov ${to}, ${reg}`);
				else lines.push(`${n > 0 ? "add" : "sub"} ${to}, ${at ?? "xzr"}, ${shifted(reg, k)}`);
				at = to;
			}
			const c = fixed.add;
			if (!plain) lines.push(at === null ? `mov ${to}, %` : `add ${to}, ${at}, %`);
			else if (at === null) lines.push(`mov ${to}, #${c}`);
			else if (c !== 0) lines.push(`${c > 0 ? "add" : "sub"} ${to}, ${at}, #${Math.abs(c)}`);
			else if (lines.length === 0) lines.push(`mov ${to}, ${at}`);
			// A new early sum breaks ties against it; the register's own old
			// value breaks them in its favour (in quarters of a line).
			const known = plain || this.early.has(key_of(fixed));
			const cost = lines.length * 4 + (known ? 0 : 2) - (from === to ? 1 : 0);
			if (!best || cost < best.cost) best = { cost, lines, fixed: plain ? null : fixed };
		};
		for (const [r, s] of this.holds) consider(r, s);
		consider(null, constant(0));
		const found = best as { cost: number; lines: string[]; fixed: Sum | null } | null;
		if (!found) refuse();
		let name = "";
		if (found.fixed) {
			const key = key_of(found.fixed);
			let e = this.early.get(key);
			if (!e) this.early.set(key, (e = { sum: found.fixed, name: `%${this.early.size}` }));
			name = e.name;
		}
		for (const l of found.lines) this.out.push(l.replace(/%$/, `${name}%`));
		this.cost += found.lines.filter((l) => !l.startsWith("mov")).length;
		this.holds.set(to, sum);
	}
}

function rewrite_loop(lines: string[], loop: Range): string[] | null {
	const t = lines.map(code);
	const body: string[] = [];
	const targets = new Set<string>();
	for (const l of t) if (/^[bct]/.test(l)) targets.add(l.slice(l.lastIndexOf(" ") + 1));
	for (let i = loop.head + 1; i < loop.back; i++) {
		if (t[i] === "") continue;
		const label = LABEL_RE.exec(t[i]);
		if (label) {
			if (targets.has(label[1])) return null;
			continue;
		}
		if (/^(?:b|b\.\w+|cbn?z|tbn?z|ret) /.test(t[i]) || REFUSED_RE.test(t[i])) return null;
		body.push(t[i]);
	}
	body.push(t[loop.back]);

	const written = new Set<string>();
	for (const l of body) {
		const instr = parse_asm_instruction_shared(l, 0);
		if (!instr) return null;
		for (const d of exact_defs(instr)) {
			const x = d.replace(/^w(?=\d)/, "x");
			if (x[0] !== "x" || x === "xzr") continue;
			if (!X_RE.test(x)) return null;
			written.add(x);
		}
	}
	const a = analyze_cfg(lines.join("\n"));
	if (!a || a.line_block[loop.head] < 0) return null;
	const entry = live_before(a, a.live_in, loop.head);
	const after = live_after_lines(a)[loop.back];
	if (!after) return null;
	const kept = [...written].filter((r) => xw_live(after, r));

	// What each register holds in the old body.
	const now = new Map<string, Sum>();
	const w = new Writer(written);
	const seen = new Set<string>();
	const read = (r: string): Sum => {
		if (!X_RE.test(r)) refuse();
		if (!seen.has(r) && !written.has(r)) {
			seen.add(r);
			now.set(r, value(r));
			w.holds.set(r, value(r));
		}
		return now.get(r) ?? refuse();
	};
	for (const r of written) {
		if (!xw_live(entry, r)) continue;
		now.set(r, value(r));
		w.holds.set(r, value(r));
	}
	let old_cost = 0;
	let made = 0;
	try {
		const bottom = COMPARE_RE.test(body[body.length - 2] ?? "") ? body.length - 2 : body.length - 1;
		for (let i = 0; i < body.length; i++) {
			if (i === bottom) finish(w, kept, now);
			const line = body[i];
			const s = sum_of(line, read);
			if (s) {
				now.set(s.to, s.sum);
				if (!line.startsWith("mov")) old_cost++;
				continue;
			}
			const instr = parse_asm_instruction_shared(line, 0)!;
			const reads = [...new Set(reads_of(instr).map((r) => r.replace(/^w(?=\d)/, "x")))].filter(
				(r) => /^x\d+$/.test(r) && r !== "x29",
			);
			const wanted = reads.map((r) => [r, read(r)] as const);
			for (const [r, sum] of wanted) w.make(r, sum);
			for (const [r, sum] of wanted) if (!same(w.holds.get(r), sum)) refuse();
			w.out.push(line);
			for (const d of exact_defs(instr)) {
				const x = d.replace(/^w(?=\d)/, "x");
				if (!X_RE.test(x)) continue;
				// Not a register the loop leaves alone: `written` has no `=`.
				const name = `=${made++}`;
				written.add(name);
				now.set(x, value(name));
				w.holds.set(x, value(name));
			}
		}
		for (const r of kept) if (!same(w.holds.get(r), now.get(r)!)) refuse();

		if (old_cost - w.cost < 2) return null;
		const text = w.out.join("\n");
		const free = [...CANDIDATES, ...written].filter(
			(r, i, all) =>
				all.indexOf(r) === i &&
				X_RE.test(r) &&
				!new RegExp(`\\b[xw]${r.slice(1)}\\b`).test(text) &&
				!xw_live(entry, r) &&
				!xw_live(after, r),
		);
		const regs = new Map<string, string>();
		const before: string[] = [];
		for (const e of w.early.values()) {
			const reg = free.shift();
			if (!reg) return null;
			regs.set(`${e.name}%`, reg);
			before.push(...add_up(e.sum, reg));
		}
		// Short loops pay for these too.
		if (before.length > 4 * (old_cost - w.cost)) return null;
		const out = lines.slice(0, loop.head);
		out.push(...before, lines[loop.head]);
		for (const l of w.out) out.push(l.replace(/%\d+%/, (m) => regs.get(m)!));
		out.push(...lines.slice(loop.back + 1));
		return out;
	} catch (e) {
		if (e instanceof Refused) return null;
		throw e;
	}
}

/** Bring the registers in `kept` up to `now`, each once nothing else still
 *  needs what it held. */
function finish(w: Writer, kept: string[], now: Map<string, Sum>): void {
	const left = new Set(kept.filter((r) => !same(w.holds.get(r), now.get(r) ?? refuse())));
	while (left.size > 0) {
		const next = [...left].find((r) => {
			const held = w.holds.get(r);
			if (!held) return true;
			return ![...left].some(
				(o) => o !== r && [...held.of.keys()].some((k) => now.get(o)!.of.has(k)),
			);
		});
		const r = next ?? refuse();
		w.make(r, now.get(r)!);
		left.delete(r);
	}
}

/** Whether a loop has enough additions to look at. */
function has_work(t: string[], loop: Range): boolean {
	let n = 0;
	for (let i = loop.head + 1; i < loop.back; i++) if (/^(?:add|sub|lsl) x/.test(t[i])) n++;
	return n >= 4;
}

/** linear_sums over lines: returns `input` itself when nothing changed. */
export function linear_sums_lines(input: string[]): string[] {
	if (!linear_sums_on) return input;
	const out: string[] = [];
	let changed = false;
	for (const [start, end] of function_chunk_bounds(input)) {
		let chunk = input.slice(start, end);
		const tried = new Set<string>();
		for (;;) {
			const t = chunk.map(code);
			const next = call_free_loops(t).findLast((l) => !tried.has(t[l.head]) && has_work(t, l));
			if (!next) break;
			tried.add(t[next.head]);
			const moved = rewrite_loop(chunk, next);
			if (moved) {
				chunk = moved;
				changed = true;
			}
		}
		for (const l of chunk) out.push(l);
	}
	return changed ? out : input;
}
