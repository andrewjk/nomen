import { analyze_cfg, function_chunk_bounds, live_after_lines } from "./asm_cycle_dead_moves.ts";
import { call_free_loops, type Range, spare_registers } from "./asm_field_licm.ts";
import { with_call_reads } from "./asm_leaf_param_regs.ts";
import { exact_defs, xw_live } from "./asm_liveness.ts";
import { code } from "./asm_loop_carry.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Array addresses and constants computed once, before the loop.
 *
 * `prev.at(i - 1)` on an Array skips its length word and steps the index
 * back, each time round:
 *
 *     sub x0, x16, #1
 *     add x9, x15, #8
 *     ldr x0, [x9, x0, lsl #3]     →     ldr x0, [x15, x16, lsl #3]
 *
 * An indexed access whose base is a register the loop never writes plus a
 * constant, and whose index is a register plus a constant, is the same
 * address as `[base + k, reg]` with both constants in k. When k isn't zero
 * the new base is computed before the loop into a spare register. The old
 * arithmetic stays for asm_late_dce.ts to sweep.
 *
 * A constant built in the loop (`mov x0, #1`, a movz/movk chain) moves out
 * the same way, when every read of it follows on the same straight line.
 *
 * And a select between 0 and a register known to hold 1 is a `cset`.
 *
 * The spares are caller-saved registers the loop never names and that are
 * not live into it; the loop makes no call.
 *
 * Kill-switch: `set_loop_address_enabled(false)`.
 */

let loop_address_on = true;

export function loop_address_enabled(): boolean {
	return loop_address_on;
}

export function set_loop_address_enabled(enabled: boolean): void {
	loop_address_on = enabled;
}

const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
const JUMP_RE = /^(?:b|b\.\w+|b[a-z]{2}|cbn?z|tbn?z|br|ret)\b/;
const INDEXED_RE = /^((?:ld|st)r\w* [a-z]\d+|str[bh]? [xw]zr), \[(x\d+), (x\d+)(?:, lsl #(\d))?\]$/;
const OFFSET_RE = /^(add|sub) (x\d+), (x\d+), #(\d+)$/;
const CONST_RE = /^(?:mov|movz) ([xw])(\d+), #(-?\w+)(?:, lsl #\d+)?$/;
const MOVK_RE = /^movk ([xw])(\d+), #\w+(?:, lsl #\d+)?$/;
const SELECT_RE = /^csel ([xw])(\d+), ([xw](?:\d+|zr)), ([xw](?:\d+|zr)), (\w+)$/;
/** Ops whose first operand is read, not written. */
const ALL_READ_RE = /^(?:str[bh]?|stur|stp|cmp|cmn|tst) /;
/** Ops that write their first operand and read the rest. */
const WRITES_FIRST_RE =
	/^(?:mov|add|sub|mul|madd|msub|sdiv|udiv|and|orr|eor|lsl|lsr|asr|csel|cinc|csinc|ldr[bh]?|ldrs[bhw]|sxtw|neg) /;
const INVERSE: Record<string, string> = {
	eq: "ne",
	ne: "eq",
	lt: "ge",
	ge: "lt",
	gt: "le",
	le: "gt",
	lo: "hs",
	hs: "lo",
	hi: "ls",
	ls: "hi",
	mi: "pl",
	pl: "mi",
};

function writes(line: string): string[] {
	const instr = line === "" ? null : parse_asm_instruction_shared(line, 0);
	return instr ? Array.from(exact_defs(instr), (d) => d.replace(/^w/, "x")) : [];
}

/** The line above `at`, on the same straight line, that last wrote `reg`;
 *  -1 when none is seen before a label. */
function last_write(t: string[], at: number, reg: string, head: number): number {
	for (let i = at - 1; i > head; i--) {
		if (LABEL_RE.test(t[i])) return -1;
		if (writes(t[i]).includes(reg)) return i;
	}
	return -1;
}

/** `reg` at line `at` as another register plus a constant. */
function as_offset(
	t: string[],
	at: number,
	reg: string,
	head: number,
): { reg: string; by: number } {
	const def = last_write(t, at, reg, head);
	const m = def < 0 ? null : OFFSET_RE.exec(t[def]);
	if (!m || m[3] === reg || last_write(t, at, m[3], head) > def) return { reg, by: 0 };
	return { reg: m[3], by: m[1] === "add" ? Number(m[4]) : -Number(m[4]) };
}

function rewrite_loop(lines: string[], loop: Range): string[] | null {
	const t = lines.map(code);
	const written = new Set<string>();
	for (let i = loop.head + 1; i <= loop.back; i++) {
		if (t[i] === "" || LABEL_RE.test(t[i])) continue;
		const instr = parse_asm_instruction_shared(t[i], 0);
		if (!instr) return null;
		for (const d of exact_defs(instr)) written.add(d.replace(/^w/, "x"));
	}
	const a = analyze_cfg(lines.join("\n"));
	if (!a) return null;
	const spare = spare_registers(a, t, loop);
	const out = lines.slice();
	const before: string[] = [];
	let changed = false;

	const bases = new Map<string, string>();
	for (let i = loop.head + 1; i < loop.back; i++) {
		const m = INDEXED_RE.exec(t[i]);
		if (!m) continue;
		const base = as_offset(t, i, m[2], loop.head);
		if (written.has(base.reg)) continue;
		const index = as_offset(t, i, m[3], loop.head);
		if (base.reg === m[2] && index.reg === m[3]) continue;
		const by = base.by + index.by * (1 << Number(m[4] ?? 0));
		let reg = by === 0 ? base.reg : bases.get(`${base.reg},${by}`);
		if (!reg) {
			if (Math.abs(by) > 4095 || spare.length === 0) continue;
			reg = spare.shift()!;
			bases.set(`${base.reg},${by}`, reg);
			before.push(`${by < 0 ? "sub" : "add"} ${reg}, ${base.reg}, #${Math.abs(by)}`);
		}
		out[i] = `${m[1]}, [${reg}, ${index.reg}${m[4] ? `, lsl #${m[4]}` : ""}]`;
		changed = true;
	}

	// 0-or-1 selects.
	for (let i = loop.head + 1; i < loop.back; i++) {
		const m = SELECT_RE.exec(t[i]);
		if (!m) continue;
		const zero = m[3].endsWith("zr") ? 3 : m[4].endsWith("zr") ? 4 : 0;
		if (!zero || !INVERSE[m[5]]) continue;
		const one = m[7 - zero];
		const def = last_write(t, i, `x${one.slice(1)}`, loop.head);
		if (def < 0 || !/^mov [xw]\d+, #1$/.test(t[def])) continue;
		out[i] = `cset ${m[1]}${m[2]}, ${zero === 3 ? INVERSE[m[5]] : m[5]}`;
		changed = true;
		if (one.slice(1) !== m[2]) continue;
		// Overwritten here: unread in between, the constant goes.
		const name = new RegExp(`\\b[xw]${m[2]}\\b`);
		const between = t.slice(def + 1, i);
		if (!between.some((l) => name.test(l) || JUMP_RE.test(l))) out[def] = "";
	}

	const after = live_after_lines(a);
	const constants = new Map<string, string>();
	for (let i = loop.head + 1; i < loop.back; i++) {
		const m = CONST_RE.exec(t[i]);
		if (!m || out[i] === "") continue;
		const reg = `x${m[2]}`;
		const chain = [i];
		let k = i + 1;
		for (; k < loop.back; k++) {
			if (t[k] === "") continue;
			const next = MOVK_RE.exec(t[k]);
			if (!next || next[2] !== m[2]) break;
			chain.push(k);
		}
		// Every read, up to the line that leaves the register dead.
		const name = new RegExp(`\\b([xw])${m[2]}\\b`, "g");
		const reads: number[] = [];
		let ok = false;
		for (; k < loop.back; k++) {
			const line = code(out[k]);
			if (line === "") continue;
			if (LABEL_RE.test(line)) break;
			if (line.search(name) >= 0) {
				const kills = writes(line).includes(reg);
				if (!ALL_READ_RE.test(line) && !WRITES_FIRST_RE.test(line)) break;
				if (/\]!|\], #/.test(line)) break;
				reads.push(k);
				if (kills) {
					ok = true;
					break;
				}
			}
			const live = after[k];
			if (!live) break;
			if (!xw_live(live, reg)) {
				ok = true;
				break;
			}
			// Live on one of the ways out, which this scan doesn't follow.
			if (JUMP_RE.test(line)) break;
		}
		if (!ok || reads.length === 0) continue;
		const key = chain.map((c) => t[c].replace(name, "$1#")).join(";");
		let to = constants.get(key);
		if (!to) {
			to = spare.shift();
			if (!to) break;
			constants.set(key, to);
			for (const c of chain) before.push(t[c].replace(name, `$1${to.slice(1)}`));
		}
		for (const r of reads) {
			const line = code(out[r]);
			const from = ALL_READ_RE.test(line) ? 0 : line.indexOf(",");
			out[r] = line.slice(0, from) + line.slice(from).replace(name, `$1${to.slice(1)}`);
		}
		for (const c of chain) out[c] = "";
		changed = true;
	}
	if (!changed) return null;
	out.splice(loop.head, 0, ...before);
	return out.filter((l, i) => l !== "" || i < loop.head);
}

/** loop_address over lines: returns `input` itself when nothing changed. */
export function loop_address_lines(input: string[]): string[] {
	if (!loop_address_on) return input;
	// Most programs' functions have no such loop: find the ones that do before
	// working out what every call reads.
	const work = new Set<number>();
	for (const [start, end] of function_chunk_bounds(input)) {
		const t = input.slice(start, end).map(code);
		if (call_free_loops(t).some((l) => has_work(t, l))) work.add(start);
	}
	return work.size ? with_call_reads(input, () => rewrite(input, work)) : input;
}

/** Whether a loop has a constant, an offset or a select to look at. */
function has_work(t: string[], loop: Range): boolean {
	let offset = false;
	let indexed = false;
	for (let i = loop.head + 1; i < loop.back; i++) {
		if (CONST_RE.test(t[i]) || SELECT_RE.test(t[i])) return true;
		offset ||= OFFSET_RE.test(t[i]);
		indexed ||= INDEXED_RE.test(t[i]);
	}
	return offset && indexed;
}

function rewrite(input: string[], work: Set<number>): string[] {
	const out: string[] = [];
	let changed = false;
	for (const [start, end] of function_chunk_bounds(input)) {
		let chunk = input.slice(start, end);
		if (!work.has(start)) {
			for (const l of chunk) out.push(l);
			continue;
		}
		const tried = new Set<string>();
		for (;;) {
			const t = chunk.map(code);
			const next = call_free_loops(t)
				.reverse()
				.find((l) => !tried.has(t[l.head]) && has_work(t, l));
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
