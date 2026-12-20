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
 * Slots are promoted while carriers last, those stored latest in the loop
 * first: their reload is the nearest the back-edge.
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
		const end = function_end(lines, p, names);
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
			if (free.length === 0) break;
			// An inner loop took it already.
			if ([...s.loads, ...s.stores].some((i) => replace.has(i))) continue;
			const ld = entry_load(s.off);
			if (!ld) continue;
			const c = free.shift()!;
			taken.add(c);
			if (c < 16) saved.push(c);
			pre.push(ld.replace("#", `q${c}, [x29, #`) + "]");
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

/** Ops whose vector destination is also read (lanes kept, or accumulated). */
const DEST_READ = /^(?:fml[as]|ml[as]|bsl|bi[tf]|ins|sri|sli|[su]dot|fcmla|tbx)\b/;

/** Whether the straight run from `at` fully writes vector register `r`
 *  before reading it; a branch or the end of the run is "no". */
function written_first(code: string[], at: number, r: number): boolean {
	for (let i = at; i < code.length; i++) {
		const t = code[i];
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
		if (/^(?:b|br|cbn?z|tbn?z)\b|^b\./.test(t)) return false;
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
