import { function_end, function_names } from "./asm_function_extent.ts";

/**
 * Vector frame slots a loop carries live in registers across it.
 *
 * mandelbrot's kernel keeps three `float[8]` arrays in the frame. The
 * vectorised inner loop runs in registers, but the block loop around it
 * stores each array at the bottom and loads it again at the top, so every
 * block waits on a store-to-load round trip through memory:
 *
 *   L.top:                              ldur q26, [x29, #168]
 *     …                               L.top:
 *     ldr q15, [x9, #0]          →      …
 *     fadd v4.2d, v15.2d, v19.2d        mov v15.16b, v26.16b
 *     …                                 fadd v4.2d, v15.2d, v19.2d
 *     str q15, [x9, #0]                 …
 *     b.lt L.top                        str q15, [x9, #0]
 *                                       mov v26.16b, v15.16b
 *                                       b.lt L.top
 *
 * A carrier register C mirrors the slot: it is loaded before the loop and
 * copied from every store into the slot, and the loop's loads of the slot
 * read C instead. The stores stay, so memory is current at every exit and
 * nothing after the loop changes.
 *
 * Soundness:
 * - The loop is a header label H whose only references are jumps inside
 *   [H, back-edge], with the line before H falling through. Every other
 *   label inside is only jumped to from inside. No call or `svc`
 *   (they clobber vector registers), and x29 is never written but by the
 *   frame pop right before a `ret`.
 * - Every store in the loop resolves to x29 plus a constant: x29 itself,
 *   or a register last set by `add xK, x29, #c` with no label (another
 *   way in) since. So no store reaches the slot's bytes except those
 *   seen, and a store that overlaps a slot is an exact 16-byte `str q`
 *   of it.
 * - C is v16–v31, so no call or tail call takes it as an argument, and the
 *   loop never names it: only the inserted lines touch it there. Either
 *   the function never names it either, or every way out of the loop
 *   writes it whole before reading it, so the value it held before the
 *   loop is never read.
 *
 * When those run out, a callee-saved v8–v15 the function never names
 * carries too: its low half is pushed after the frame record and popped
 * before each frame pop (see callee_frame_ok for when that is safe).
 *
 * Past those, a v16–v31 register the loop names only between the slot's
 * loads and its stores carries it in that gap (see gap_carrier).
 *
 * Slots are promoted while carriers last, those stored latest in the loop
 * first: their reload is the nearest the back-edge. A slot zeroed in the
 * straight run before the loop starts its carrier with `movi` instead of a
 * load (see known_zero), and loop-invariant splats are made once before
 * the loop first (see hoist_broadcasts).
 *
 * Kill-switch: `set_vector_slot_promote_enabled(false)`.
 */

let on = true;

export function vector_slot_promote_enabled(): boolean {
	return on;
}

export function set_vector_slot_promote_enabled(enabled: boolean): void {
	on = enabled;
}

const STP_FRAME = "stp x29, x30, [sp, #-16]!";
const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
const BRANCH_RE =
	/^(?:b(?:\.\w+)?|cbn?z|tbn?z)\s+(?:[wx]\d+,\s*)?(?:#\d+,\s*)?([A-Za-z_.$][\w.$]*)$/;
const Q_ACCESS_RE = /^(ldu?r|stu?r) q(\d+), \[(x\d+)(?:, #(-?\d+))?\]$/;
const STORE_RE = /^(?:st[a-z0-9]*)\s/;
/** The x registers an instruction writes: its first operand (when not a
 *  store, compare or branch) and any writeback base. */
function written_x(t: string): string[] {
	const out: string[] = [];
	const wb = /\[(x\d+)[^\]]*\]!|\[(x\d+)\], #/.exec(t);
	if (wb) out.push(wb[1] ?? wb[2]);
	if (STORE_RE.test(t) || /^(?:cmp|cmn|tst|fcmp|b|cbn?z|tbn?z)\b/.test(t)) return out;
	const d = /^\S+ ([xw])(\d+)\b/.exec(t);
	if (d) out.push(`x${d[2]}`);
	const pair = /^ldp ([xw])\d+, ([xw])(\d+)\b/.exec(t);
	if (pair) out.push(`x${pair[3]}`);
	return out;
}

const MEM_RE = /\[(x\d+|sp)(?:, #(-?\d+))?\]/;
const ADD_FRAME_RE = /^add (x\d+), x29, #(\d+)$/;

function code_of(line: string): string {
	const t = line.trim();
	const c = t.indexOf("//");
	return c < 0 ? t : t.slice(0, c).trim();
}

/** Registers named in `t`: their numbers, by family (x/w and vector). */
function vector_names(t: string, out: Set<number>): void {
	for (const m of t.matchAll(/\b[bhsdqv](\d+)\b/g)) out.add(Number(m[1]));
}

/** Width in bytes of a store, by its register spelling and op. */
function store_width(t: string): number {
	if (t.startsWith("stp ")) {
		const r = /^stp ([a-z])/.exec(t)![1];
		return r === "q" ? 32 : r === "x" || r === "d" ? 16 : 8;
	}
	if (/^st(?:u)?rb /.test(t)) return 1;
	if (/^st(?:u)?rh /.test(t)) return 2;
	const r = /^stu?r ([a-z])/.exec(t)?.[1];
	return r === "q"
		? 16
		: r === "x" || r === "d"
			? 8
			: r === "w" || r === "s"
				? 4
				: r === "h"
					? 2
					: 1;
}

export function vector_slot_promote_lines(input: string[]): string[] {
	if (!on || !input.some((l) => l.includes("q") && l.includes("[x"))) return input;
	let names: Set<string> | null = null;
	let out: string[] | null = null;
	let lines = input;
	for (let p = 0; p < lines.length; p++) {
		if (code_of(lines[p]) !== STP_FRAME) continue;
		names ??= function_names(lines);
		let end = function_end(lines, p, names);
		const hoisted = hoist_broadcasts(lines, p, end);
		if (hoisted) {
			out = hoisted.lines;
			lines = out;
			end += hoisted.added;
		}
		const next = promote_function(lines, p, end);
		if (next) {
			out = next.lines;
			lines = out;
			p = end + next.added - 1;
		} else {
			p = end - 1;
		}
	}
	return out ?? input;
}

const BROADCAST_FMOV_RE = /^fmov d(\d+), d(\d+)$/;

/**
 * Loop-invariant broadcasts hoisted out of loops. A vectorised body splats
 * a scalar at each use, `fmov dA, dB` then `dup vA.2d, vA.d[0]`, so an
 * unrolled body repeats it:
 *
 *   L.top:                              fmov d9, d16
 *     fmov d9, d16                      dup v9.2d, v9.d[0]
 *     dup v9.2d, v9.d[0]         →    L.top:
 *     fadd v0.2d, v15.2d, v9.2d          fadd v0.2d, v15.2d, v9.2d
 *     …                                  …
 *     fmov d9, d16                       fadd v1.2d, v15.2d, v9.2d
 *     dup v9.2d, v9.d[0]
 *     fadd v1.2d, v15.2d, v9.2d
 *
 * Sound when (in a loop loop_ok accepts) every pair is the same, B is named
 * nowhere else in the loop (so the value splatted never changes), nothing
 * else in the loop writes A, and A is written before it is read on the
 * first way through the loop and on every way out of it: the pairs then
 * only ever rewrite the value A already holds.
 */
function hoist_broadcasts(
	lines: string[],
	start: number,
	end: number,
): { lines: string[]; added: number } | null {
	if (!lines.slice(start, end).some((l) => l.includes("dup v"))) return null;
	const code: string[] = [];
	for (let i = start; i < end; i++) {
		const t = code_of(lines[i]);
		if (t.includes("\n")) return null;
		code.push(t);
	}
	const labels = new Map<string, number>();
	const jumps: [number, string][] = [];
	for (let i = 0; i < code.length; i++) {
		const l = LABEL_RE.exec(code[i]);
		if (l) labels.set(l[1], i);
		const b = BRANCH_RE.exec(code[i]);
		if (b) jumps.push([i, b[1]]);
	}
	const drop = new Set<number>();
	const inserts = new Map<number, string[]>();
	for (const [e, target] of jumps) {
		const h = labels.get(target);
		if (h === undefined || h >= e || inserts.has(h)) continue;
		if (!loop_ok(code, h, e, labels, jumps)) continue;
		let pair: [number, number] | null = null;
		const at: number[] = [];
		let ok = true;
		for (let i = h + 1; i < e && ok; i++) {
			const f = BROADCAST_FMOV_RE.exec(code[i]);
			if (!f || code[i + 1] !== `dup v${f[1]}.2d, v${f[1]}.d[0]`) continue;
			const a = Number(f[1]);
			const b = Number(f[2]);
			if (a === b || (pair && (pair[0] !== a || pair[1] !== b))) ok = false;
			pair = [a, b];
			at.push(i);
			i++;
		}
		if (!ok || !pair || at.some((i) => drop.has(i))) continue;
		const [a, b] = pair;
		const mine = new Set(at.flatMap((i) => [i, i + 1]));
		for (let i = h; i <= e && ok; i++) {
			if (mine.has(i)) continue;
			const names = new Set<number>();
			vector_names(code[i], names);
			if (names.has(b)) ok = false;
			else if (names.has(a)) {
				// A read is fine; a write (A as the destination) is not.
				// Any load naming it (ldp's second register, ld1's list)
				// counts as a write too.
				const d = /^(\S+) [bhsdqv](\d+)\b/.exec(code[i]);
				if (code[i].startsWith("ld") || code[i].includes("{")) ok = false;
				else if (
					d &&
					Number(d[2]) === a &&
					!STORE_RE.test(code[i]) &&
					!/^(?:fcmp|fcmpe|cmp|tst)\b/.test(code[i])
				) {
					ok = false;
				}
			}
		}
		if (!ok || !written_first(code, h + 1, a, labels)) continue;
		const exits: number[] = [];
		for (const [from, to] of jumps) {
			if (from < h || from > e) continue;
			const x = labels.get(to);
			if (x !== undefined && (x < h || x > e)) exits.push(x);
		}
		if (!/^b\s/.test(code[e])) exits.push(e + 1);
		if (!exits.every((x) => written_first(code, x, a, labels))) continue;
		for (const i of mine) drop.add(i);
		inserts.set(h, [code[at[0]], code[at[0] + 1]]);
	}
	if (inserts.size === 0) return null;
	const out = lines.slice(0, start);
	let added = 0;
	for (let i = 0; i < code.length; i++) {
		const pre = inserts.get(i);
		if (pre) {
			out.push(...pre);
			added += pre.length;
		}
		if (drop.has(i)) {
			added -= 1;
			continue;
		}
		out.push(lines[start + i]);
	}
	out.push(...lines.slice(end));
	return { lines: out, added };
}

interface Slot {
	off: number;
	loads: number[];
	stores: number[];
}

function promote_function(
	lines: string[],
	start: number,
	end: number,
): { lines: string[]; added: number } | null {
	const code: string[] = [];
	const used = new Set<number>();
	for (let i = start; i < end; i++) {
		const t = code_of(lines[i]);
		if (t.includes("\n")) return null;
		code.push(t);
		vector_names(t, used);
	}
	const taken = new Set<number>();
	// Callee-saved registers the function never names, usable once it saves
	// them (see callee_frame_ok).
	const callee = callee_frame_ok(code)
		? [8, 9, 10, 11, 12, 13, 14, 15].filter((r) => !used.has(r))
		: [];
	const saved: number[] = [];
	const labels = new Map<string, number>();
	const jumps: [number, string][] = [];
	for (let i = 0; i < code.length; i++) {
		const l = LABEL_RE.exec(code[i]);
		if (l) labels.set(l[1], i);
		const b = BRANCH_RE.exec(code[i]);
		if (b) jumps.push([i, b[1]]);
	}
	const inserts = new Map<number, string[]>();
	const replace = new Map<number, string>();
	for (const [e, target] of jumps) {
		const h = labels.get(target);
		if (h === undefined || h >= e) continue;
		if (!loop_ok(code, h, e, labels, jumps)) continue;
		const slots = loop_slots(code, h, e);
		if (!slots || slots.length === 0) continue;
		slots.sort((a, b) => Math.max(...b.stores) - Math.max(...a.stores));
		const free = [...carriers(code, h, e, used, labels, jumps), ...callee].filter(
			(r) => !taken.has(r),
		);
		const pre: string[] = [];
		for (const s of slots) {
			// An inner loop took it already.
			if ([...s.loads, ...s.stores].some((i) => replace.has(i))) continue;
			const ld = entry_load(s.off);
			if (!ld) continue;
			let c: number | undefined = free.shift();
			if (c === undefined) {
				for (let r = 16; r <= 31 && c === undefined; r++) {
					if (!taken.has(r) && gap_carrier(code, h, e, s, r, labels, jumps)) c = r;
				}
			}
			if (c === undefined) continue;
			taken.add(c);
			if (c < 16) saved.push(c);
			pre.push(
				known_zero(code, h, s.off) ? `movi v${c}.2d, #0` : ld.replace("#", `q${c}, [x29, #`) + "]",
			);
			for (const i of s.loads) {
				const m = Q_ACCESS_RE.exec(code[i])!;
				replace.set(i, `mov v${m[2]}.16b, v${c}.16b`);
			}
			for (const i of s.stores) {
				const m = Q_ACCESS_RE.exec(code[i])!;
				replace.set(i, `${code[i]}\n__AFTER__mov v${c}.16b, v${m[2]}.16b`);
			}
		}
		if (pre.length) inserts.set(h, pre);
	}
	if (inserts.size === 0) return null;
	const out = lines.slice(0, start);
	let added = 0;
	for (let i = 0; i < code.length; i++) {
		const pre = inserts.get(i);
		if (pre) {
			out.push(...pre);
			added += pre.length;
		}
		if (saved.length && code[i] === "ldp x29, x30, [sp], #16") {
			for (const c of [...saved].reverse()) out.push(`ldr d${c}, [sp], #16`);
			added += saved.length;
		}
		const r = replace.get(i);
		if (r === undefined) out.push(lines[start + i]);
		else if (r.includes("\n__AFTER__")) {
			const [a, b] = r.split("\n__AFTER__");
			out.push(a, b);
			added += 1;
		} else out.push(r);
		if (i === 0 && saved.length) {
			for (const c of saved) out.push(`str d${c}, [sp, #-16]!`);
			added += saved.length;
		}
	}
	out.push(...lines.slice(end));
	return { lines: out, added };
}

/**
 * Whether pushes can go right after the frame record: every frame pop is
 * followed by a `ret` or a jump (it ends the function's way out, so the
 * restores before it run on every exit), the frame is the `sub sp` and
 * `mov x29, sp` the prologue ends with, and nothing reaches past it into
 * the save area or the caller's arguments, which the pushes move.
 */
function callee_frame_ok(code: string[]): boolean {
	if (code[0] !== STP_FRAME) return false;
	let frame = -1;
	for (let i = 1; i < code.length; i++) {
		const sub = /^sub sp, sp, #(\d+)$/.exec(code[i]);
		if (sub && code[i + 1] === "mov x29, sp") {
			frame = Number(sub[1]);
			break;
		}
		if (
			!/^(?:str [dx]\d+, \[sp, #-16\]!|stp [dx]\d+, [dx]\d+, \[sp, #-(?:16|32)\]!|mov x\d+, x\d+)$/.test(
				code[i],
			)
		) {
			return false;
		}
	}
	if (frame < 0) return false;
	for (let i = 0; i < code.length; i++) {
		const t = code[i];
		if (t === "ldp x29, x30, [sp], #16" && !/^(?:ret|b\s)/.test(code[i + 1] ?? "")) return false;
		for (const m of t.matchAll(/\[(?:x29|sp), #(\d+)\]/g)) if (Number(m[1]) >= frame) return false;
	}
	return true;
}

/** v16–v31 registers loop [h, e] can carry a slot in: never named in the
 *  function, or not named in the loop and written before any read on every
 *  way out of it (so the value the carrier destroys is never wanted). */
function carriers(
	code: string[],
	h: number,
	e: number,
	used: Set<number>,
	labels: Map<string, number>,
	jumps: [number, string][],
): number[] {
	const in_loop = new Set<number>();
	for (let i = h; i <= e; i++) vector_names(code[i], in_loop);
	const exits: number[] = [];
	for (const [from, target] of jumps) {
		if (from < h || from > e) continue;
		const at = labels.get(target);
		if (at !== undefined && (at < h || at > e)) exits.push(at);
	}
	if (!/^b\s/.test(code[e])) exits.push(e + 1);
	const out: number[] = [];
	for (let r = 16; r <= 31; r++) {
		if (!used.has(r)) out.push(r);
		else if (!in_loop.has(r) && exits.every((x) => written_first(code, x, r))) out.push(r);
	}
	return out;
}

/**
 * Whether v16–v31 register `r`, which loop [h, e] names, can still carry
 * slot `s`: the loop uses it only in a straight run that every load of the
 * slot precedes and every store follows. From the run's first line (a
 * whole write, so the value r held is never read there) to the slot's
 * last store there is no label and no branch, so a path that reaches the
 * run (no label a jump names) passes every store after it, and each
 * store's copy restores r. A
 * path that skips the run never touches r. Either way r holds the slot at
 * each load. Every way out writes r before reading it.
 */
function gap_carrier(
	code: string[],
	h: number,
	e: number,
	s: Slot,
	r: number,
	labels: Map<string, number>,
	jumps: [number, string][],
): boolean {
	let first = -1;
	let last = -1;
	for (let i = h; i <= e; i++) {
		const names = new Set<number>();
		vector_names(code[i], names);
		if (!names.has(r)) continue;
		if (first < 0) first = i;
		last = i;
	}
	if (first < 0) return false;
	if (s.loads.some((i) => i >= first) || s.stores.some((i) => i <= last)) return false;
	if (!written_first(code, first, r)) return false;
	const end = Math.max(...s.stores);
	const targets = new Set(jumps.map(([, to]) => to));
	for (let i = first; i <= end; i++) {
		const t = code[i];
		const l = LABEL_RE.exec(t);
		// A label nothing jumps to (an unrolled loop's leftover) is no way in.
		if ((l && targets.has(l[1])) || BRANCH_RE.test(t) || /^(?:br|ret)\b/.test(t)) return false;
	}
	const exits: number[] = [];
	for (const [from, target] of jumps) {
		if (from < h || from > e) continue;
		const at = labels.get(target);
		if (at !== undefined && (at < h || at > e)) exits.push(at);
	}
	if (!/^b\s/.test(code[e])) exits.push(e + 1);
	return exits.every((x) => written_first(code, x, r, labels));
}

/** Ops whose vector destination is also read (lanes kept, or accumulated). */
const DEST_READ = /^(?:fml[as]|ml[as]|bsl|bi[tf]|ins|sri|sli|[su]dot|fcmla|tbx)\b/;

/** Whether every path from `at` fully writes vector register `r` before
 *  reading it. Branches to a known label are followed (a line seen before
 *  on the path counts as "yes": a loop back to it reads nothing new); any
 *  other way out is "no". Without `labels`, a branch is "no". */
function written_first(
	code: string[],
	at: number,
	r: number,
	labels?: Map<string, number>,
	seen: Set<number> = new Set(),
): boolean {
	for (let i = at; i < code.length; i++) {
		const t = code[i];
		if (seen.has(i)) return true;
		seen.add(i);
		if (t === "" || LABEL_RE.test(t)) continue;
		if (/^ret\b/.test(t) || /^bl\s/.test(t)) return true;
		const names = new Set<number>();
		vector_names(t, names);
		if (names.has(r)) {
			const m = /^(\S+) ([bhsdqv])(\d+)(\.\w+)?(\[)?/.exec(t);
			if (!m || Number(m[3]) !== r || m[5] || STORE_RE.test(t) || DEST_READ.test(t)) return false;
			if (/^(?:fcmp|fcmpe|cmp|tst)\b/.test(t)) return false;
			const rest = new Set<number>();
			vector_names(t.slice(m[0].length), rest);
			return !rest.has(r);
		}
		if (/^(?:b|br|cbn?z|tbn?z)\b|^b\./.test(t)) {
			const br = BRANCH_RE.exec(t);
			const to = br && labels ? labels.get(br[1]) : undefined;
			if (to === undefined) return false;
			if (!written_first(code, to, r, labels, seen)) return false;
			if (/^b\s/.test(t)) return true;
		}
	}
	return false;
}

/**
 * Whether the 16 frame bytes at x29+`off` are known zero on the way into
 * loop header `h`: walking back through the straight run before it
 * (conditional branches fall through into it), the last store to each byte
 * is of `xzr`/`wzr`. A label, a call, a store the frame can't place, or a
 * write to x29 ends the walk; a byte it hasn't settled by then is unknown.
 */
function known_zero(code: string[], h: number, off: number): boolean {
	const settled = new Set<number>();
	for (let i = h - 1; i >= 0; i--) {
		const t = code[i];
		if (t === "") continue;
		// A conditional branch's fall-through is the run's only way on; a
		// label is another way in.
		if (/^b\.|^(?:cbn?z|tbn?z)\b/.test(t)) continue;
		if (LABEL_RE.test(t) || /^(?:b|bl|blr|br|ret|svc)\b/.test(t)) return false;
		if (/^\S+ (?:x29|w29)\b/.test(t) && !STORE_RE.test(t)) return false;
		if (!STORE_RE.test(t)) continue;
		const mem = MEM_RE.exec(t);
		if (!mem || mem[1] !== "x29" || /\]!|\], #/.test(t)) return false;
		const at = Number(mem[2] ?? 0);
		const w = store_width(t);
		const zero = /^st(?:u?r[bh]?|p) (?:[xw]zr)(?:, [xw]zr)?, \[/.test(t);
		for (let b = Math.max(at, off); b < Math.min(at + w, off + 16); b++) {
			if (settled.has(b)) continue;
			if (!zero) return false;
			settled.add(b);
		}
		if (settled.size === 16) return true;
	}
	return false;
}

/** `ldur q?, #off` / `ldr` spelling for the entry load, or null when the
 *  offset fits neither form. */
function entry_load(off: number): string | null {
	if (off >= -256 && off <= 255) return `ldur #${off}`;
	if (off >= 0 && off % 16 === 0 && off <= 65520) return `ldr #${off}`;
	return null;
}

function loop_ok(
	code: string[],
	h: number,
	e: number,
	labels: Map<string, number>,
	jumps: [number, string][],
): boolean {
	if (h === 0) return false;
	for (let j = h - 1; j >= 0; j--) {
		if (code[j] === "") continue;
		if (/^(?:b|br|ret)\b/.test(code[j]) && !code[j].startsWith("b.")) return false;
		break;
	}
	for (const [from, target] of jumps) {
		const at = labels.get(target);
		if (at === undefined) continue;
		const inside_target = at >= h && at <= e;
		const inside_from = from >= h && from <= e;
		if (inside_target && !inside_from) return false;
	}
	for (let i = h; i <= e; i++) {
		const t = code[i];
		if (/^(?:bl|blr|svc|br)\b/.test(t)) return false;
		// The frame pop on a return path leaves the loop with it.
		const pops = t === "ldp x29, x30, [sp], #16" && code[i + 1] === "ret";
		if (
			/^\S+ (?:x29|w29)\b/.test(t) &&
			!STORE_RE.test(t) &&
			!pops &&
			!/^(?:cmp|cmn|tst)\b/.test(t)
		) {
			return false;
		}
		if (/\[x29[^\]]*\]!|\[x29\], #/.test(t)) return false;
	}
	return true;
}

/** The loop's 16-byte frame slots read through `ldr q` and written only by
 *  exact `str q`, or null when some store can't be placed in the frame. */
function loop_slots(code: string[], h: number, e: number): Slot[] | null {
	// Frame bases, in program order: what each register holds is known
	// from its `add xK, x29, #c` until it is written again or a label
	// (another way in) is reached.
	const known = new Map<string, number>();
	const slots = new Map<number, Slot>();
	const stores: [number, number, number][] = [];
	for (let i = h + 1; i <= e; i++) {
		const t = code[i];
		if (LABEL_RE.test(t)) {
			known.clear();
			continue;
		}
		const a = ADD_FRAME_RE.exec(t);
		if (a) {
			known.set(a[1], Number(a[2]));
			continue;
		}
		const mem = MEM_RE.exec(t);
		if (mem) {
			const is_store = STORE_RE.test(t);
			const base = mem[1];
			const resolved = base === "x29" ? 0 : known.get(base);
			if (resolved === undefined) {
				if (is_store) return null;
			} else {
				const off = resolved + Number(mem[2] ?? 0);
				if (is_store) stores.push([i, off, store_width(t)]);
				const q = Q_ACCESS_RE.exec(t);
				if (q) {
					let s = slots.get(off);
					if (!s) slots.set(off, (s = { off, loads: [], stores: [] }));
					(q[1].startsWith("st") ? s.stores : s.loads).push(i);
				}
			}
		}
		for (const d of written_x(t)) known.delete(d);
	}
	const out: Slot[] = [];
	for (const s of slots.values()) {
		if (s.loads.length === 0 || s.stores.length === 0) continue;
		const own = new Set(s.stores);
		const clash = stores.some(([i, off, w]) => !own.has(i) && off < s.off + 16 && s.off < off + w);
		if (clash) continue;
		if (out.some((o) => o.off < s.off + 16 && s.off < o.off + 16)) continue;
		out.push(s);
	}
	return out;
}
