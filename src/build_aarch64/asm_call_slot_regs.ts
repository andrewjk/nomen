import { join_lines, split_lines } from "../build_common/asm_lines.ts";
import { function_entries } from "./asm_function_extent.ts";
import { FRAME_OBJECTS } from "./utils/stack_var.ts";
/**
 * Read-only frame slots in callee-saved registers, for functions that call.
 *
 * keep_leaf_slots_in_registers keeps a leaf's read-only parameter slots in
 * caller-saved spares. A function that calls cannot: the call clobbers
 * them. So a loop such as json_parse_elements' — `string s` and `ref int
 * pos` homed in the frame, a call to json_parse_value every iteration —
 * reloads the pointer pair and the `ref` address from the frame several
 * times per iteration:
 *
 *     ldp x0, x1, [x29, #0]       ; s
 *     ldr x2, [x29, #16]          ; &pos
 *     bl json_parse_value
 *
 * A callee-saved register survives the call. When the function never names
 * one (x19–x28), the slot's value can live there for the whole body, at
 * the price of one save in the prologue and one restore per epilogue:
 *
 * - the slot's only write is one 64-bit `str xA, [x29, #N]` in the
 *   prologue (before any label or branch) with xA still its entry value;
 *   no other store touches its bytes, and x29 never escapes as an address
 *   (an `add xK, x29, #k` the next instruction overwrites unread is dead
 *   and doesn't count);
 * - the store STAYS (any other read of the slot still sees its value) and
 *   gains a `mov xR, xA`; each plain `ldr xD, [x29, #N]` becomes
 *   `mov xD, xR`, and an `ldp` over two promoted slots two moves;
 * - the frame has the standard shape (`stp x29, x30` entry, pushes,
 *   `sub sp, sp, #F`, `mov x29, sp`), every `ret` follows the frame
 *   restore `ldp x29, x30, [sp], #16`, no branch leaves the function, and
 *   no access reaches at or above F or reads sp in the prologue (incoming
 *   stack arguments would move with the extra push);
 * - it pays: at least one load sits inside a loop (between a label and a
 *   later backward branch to it), and at least two loads in all.
 *
 * Runs before the copy coalescer, which folds the moves into their uses.
 * Kill-switch: `set_call_slot_regs_enabled(false)`.
 */

let call_slot_regs_on = true;
let mutable_slots_on = true;

export function set_call_slot_locals_enabled(enabled: boolean): void {
	mutable_slots_on = enabled;
}

export function call_slot_regs_enabled(): boolean {
	return call_slot_regs_on;
}

export function set_call_slot_regs_enabled(enabled: boolean): void {
	call_slot_regs_on = enabled;
}

const STP_FRAME = "stp x29, x30, [sp, #-16]!";
const LDP_FRAME = "ldp x29, x30, [sp], #16";
// Highest first: the method ABI parks self and params in x19–x22.
const CALLEE_SAVED = ["x28", "x27", "x26", "x25", "x24", "x23", "x22", "x21", "x20", "x19"];
const MEM_RE = /\[x29(?:, #(-?\d+))?\]/;
const LABEL_RE = /^([\w.$]+):$/;
const PLAIN_DEF_RE =
	/^(ldr|ldrb|ldrh|ldrsw|ldrsb|ldrsh|ldur|mov|movz|movn|add|sub|and|orr|eor|lsl|lsr|asr|mul|madd|adrp|adr|csel|cset) [xw](\d+), (.*)$/;

function mentions(text: string, num: string): boolean {
	return new RegExp(`\\b[xw]${num}\\b`).test(text);
}

/** `add xK, x29, #k` whose next code line overwrites xK without reading it. */
function dead_frame_address(lines: string[], i: number, end: number): boolean {
	const m = /^(?:add|sub) x(\d+), x29, #\d+$/.exec(lines[i].trim());
	if (!m) return false;
	for (let k = i + 1; k < end; k++) {
		const t = lines[k].trim();
		if (t === "" || t.startsWith("//")) continue;
		const d = PLAIN_DEF_RE.exec(t);
		if (!d || d[2] !== m[1]) return false;
		if (/!\s*$|\], #/.test(d[3])) return false;
		return !mentions(d[3], m[1]);
	}
	return false;
}

function store_bytes(op: string, reg: string): number {
	const pair = op === "stp" || op === "stnp";
	let size: number;
	if (op.endsWith("b")) size = 1;
	else if (op.endsWith("h")) size = 2;
	else if (reg[0] === "w" || reg[0] === "s") size = 4;
	else if (reg[0] === "q") size = 16;
	else size = 8;
	return pair ? size * 2 : size;
}

function branch_target(t: string): string | undefined {
	const m = /^(?:b|bl|b\.\w+|cbn?z|tbn?z)\s+(.*)$/.exec(t);
	if (!m) return undefined;
	const parts = m[1].split(",");
	return parts[parts.length - 1].trim();
}

const PAIR_RE = /^(stp|ldp) (x\d+|xzr), (x\d+|xzr), \[x29, #(\d+)\]$/;

type Local = { off: number; lines: number[]; reg?: string };

/** Bytes a frame access covers, from its mnemonic and first register. */
export function access_bytes(op: string, reg: string): number {
	if (/^(ldp|stp|ldnp|stnp|ldpsw)$/.test(op)) return store_bytes("stp", reg);
	if (/^(ldrb|ldrsb|ldurb|strb|sturb)$/.test(op)) return 1;
	if (/^(ldrh|ldrsh|ldurh|strh|sturh)$/.test(op)) return 2;
	if (/^(ldrsw|ldursw)$/.test(op)) return 4;
	return store_bytes("str", reg);
}

/**
 * Slots whose every access is `str xN|xzr, [x29, #off]` or
 * `ldr xN, [x29, #off]`: no other frame access overlaps their eight bytes.
 * With `pairs`, half of an `stp`/`ldp` of two such words counts too.
 */
export function local_slots(lines: string[], body: number, end: number, pairs = false): Local[] {
	const plain = new Map<number, number[]>();
	const other: [number, number][] = [];
	for (let i = body; i < end; i++) {
		const t = lines[i].trim();
		const mm = MEM_RE.exec(t);
		if (!mm) continue;
		const off = mm[1] === undefined ? 0 : Number(mm[1]);
		const m = /^(\w+)\s+([xwsdqbh]\d+|xzr|wzr)\b/.exec(t);
		if (!m) return [];
		if (/^(?:str (?:x\d+|xzr)|ldr x\d+), \[x29, #\d+\]$/.test(t)) {
			const list = plain.get(off);
			if (list) list.push(i);
			else plain.set(off, [i]);
			continue;
		}
		if (pairs && PAIR_RE.test(t)) {
			for (const o of [off, off + 8]) {
				const list = plain.get(o);
				if (list) list.push(i);
				else plain.set(o, [i]);
			}
			continue;
		}
		other.push([off, off + access_bytes(m[1], m[2])]);
	}
	const out: Local[] = [];
	for (const [off, list] of plain) {
		if (other.some(([lo, hi]) => lo < off + 8 && off < hi)) continue;
		let clash = false;
		for (const o of plain.keys()) if (o !== off && Math.abs(o - off) < 8) clash = true;
		if (!clash) out.push({ off, lines: list });
	}
	return out;
}

/**
 * The frame offset below which slots are reachable only as `[x29, #k]`:
 * Infinity when the whole frame is, null when nothing is known. An address
 * taken with `add xK, x29, #k` reaches its object at k and up (and the
 * length word an array keeps just below its data), never a slot under it —
 * the rule asm_frame_escape.ts uses. x29 must appear in no other form, and
 * no sp-relative access or address may reach up into the frame (sp sits
 * below x29 by whatever the code has pushed or reserved, tracked along the
 * text).
 */
export function private_frame_top(
	lines: string[],
	start: number,
	body: number,
	end: number,
	addresses?: number[],
): number | null {
	let top = Infinity;
	let depth = 0;
	for (let i = body; i < end; i++) {
		const t = lines[i].trim();
		if (t === "" || t.startsWith("//")) continue;
		const code = t.replace(/\s*\/\/.*$/, "");
		if (code === LDP_FRAME) continue;
		const address = /^add x\d+, x29, #(\d+)$/.exec(code);
		if (address) {
			top = Math.min(top, Number(address[1]) - 8);
			addresses?.push(Number(address[1]));
			continue;
		}
		if (/\bx29\b/.test(code.replace(/\[x29(?:, #\d+)?\]/g, ""))) return null;
		if (!/\bw?sp\b/.test(code)) continue;
		let m: RegExpExecArray | null;
		if ((m = /^sub sp, sp, #(\d+)$/.exec(code))) {
			depth += Number(m[1]);
		} else if ((m = /^add sp, sp, #(\d+)$/.exec(code))) {
			depth -= Number(m[1]);
			// The function's own frame release, before the saved registers pop.
			if (depth < 0) depth = 0;
		} else if ((m = /\[sp, #-(\d+)\]!$/.exec(code))) {
			depth += Number(m[1]);
		} else if ((m = /\[sp\], #(\d+)$/.exec(code))) {
			depth -= Number(m[1]);
			if (depth < 0) depth = 0;
		} else if ((m = /\[sp(?:, #(\d+))?\]$/.exec(code))) {
			const k = m[1] === undefined ? 0 : Number(m[1]);
			const access = /^(\w+) (\w+)/.exec(code);
			if (!access || k + access_bytes(access[1], access[2]) > depth) return null;
		} else if ((m = /^add x\d+, sp, #(\d+)$/.exec(code))) {
			// An address into the pushed area: assume it spans to its top.
			if (Number(m[1]) >= depth) return null;
		} else {
			return null;
		}
	}
	return top;
}

/** The frame's separately allocated objects as [start, end), from the
 *  prologue's fact line. */
function read_frame_objects(lines: string[], start: number, body: number): [number, number][] {
	for (let i = start; i < body; i++) {
		const t = lines[i].trim();
		if (!t.startsWith(FRAME_OBJECTS)) continue;
		return t
			.slice(FRAME_OBJECTS.length)
			.split(" ")
			.map((o): [number, number] => {
				const [at, size] = o.split(":").map(Number);
				return [at, at + size];
			});
	}
	return [];
}

/**
 * Whether no address the function takes reaches the word at `off`: each lies
 * more than a length word above it, or inside objects that don't hold it.
 * (Codegen allocates every multi-word object whole. The word right after a
 * one-word object still isn't trusted to be separate from it.)
 */
function out_of_reach(off: number, addresses: number[], objects: [number, number][]): boolean {
	return addresses.every((k) => {
		if (off + 8 <= k - 8) return true;
		const homes = objects.filter(([lo, hi]) => lo <= k && k < hi);
		if (homes.length === 0) return false;
		return homes.every(([lo, hi]) => {
			if (off < hi && lo - 8 < off + 8) return false;
			return off !== hi || hi - lo > 8;
		});
	});
}

/** Which words of the frame no address the function takes reaches (see
 *  private_frame_top and out_of_reach), or null when nothing is known. */
export function unreachable_slots(
	lines: string[],
	start: number,
	body: number,
	end: number,
): ((off: number) => boolean) | null {
	const addresses: number[] = [];
	const top = private_frame_top(lines, start, body, end, addresses);
	if (top === null) return null;
	const objects = read_frame_objects(lines, start, body);
	return (off) => off + 8 <= top || out_of_reach(off, addresses, objects);
}

function rewrite_function(lines: string[], start: number, end: number): boolean {
	const text = (i: number): string => lines[i].trim();
	// Frame shape.
	let frame = -1;
	let body = -1;
	for (let i = start + 1; i < end && i < start + 40; i++) {
		const t = text(i);
		if (t === "mov x29, sp") {
			body = i + 1;
			break;
		}
		const sm = /^sub sp, sp, #(\d+)$/.exec(t);
		if (sm) frame = Number(sm[1]);
		// An incoming stack argument read off sp (`ldr x20, [sp, #48]`): its
		// offset counts the pushes so far, and the saves added here would
		// shift it.
		if (/\[sp(?:, #\d+)?\]$/.test(t)) return false;
		if (LABEL_RE.test(t) || /^(b|b\.\w+|cbn?z|tbn?z|br|ret|bl|blr)\b/.test(t)) return false;
	}
	if (frame < 0 || body < 0) return false;
	const used = new Set<string>();
	const labels = new Map<string, number>();
	for (let i = start; i < end; i++) {
		const m = LABEL_RE.exec(text(i));
		if (m) labels.set(m[1], i);
	}
	const objects = read_frame_objects(lines, start, body);
	const taken_addresses: number[] = [];
	let has_call = false;
	let rets = 0;
	const loop_ranges: [number, number][] = [];
	const skips: [number, number][] = [];
	let prev_code = "";
	for (let i = start + 1; i < end; i++) {
		const t = text(i);
		if (t === "" || t.startsWith("//")) continue;
		for (const m of t.matchAll(/\b[xw](\d+)\b/g)) used.add(`x${m[1]}`);
		if (/^(br|blr)\b/.test(t)) return false;
		if (t === STP_FRAME && i !== start) return false;
		if (/^bl\b/.test(t)) has_call = true;
		if (t === "ret") {
			if (prev_code !== LDP_FRAME) return false;
			rets++;
		}
		const target = branch_target(t);
		if (target && !/^bl\b/.test(t)) {
			const at = labels.get(target);
			if (at === undefined) return false;
			if (at < i) loop_ranges.push([at, i]);
			else skips.push([i, at]);
		}
		if (/^(add|sub|mov)\s+[xw]\d+, x29\b/.test(t) && !dead_frame_address(lines, i, end)) {
			const address = /^add x\d+, x29, #(\d+)$/.exec(t);
			if (!address || !mutable_slots_on) return false;
			taken_addresses.push(Number(address[1]));
		}
		const mm = MEM_RE.exec(t);
		if (mm) {
			if (/\[x29[^\]]*\]!/.test(t) || /\[x29\],/.test(t)) return false;
			const off = mm[1] === undefined ? 0 : Number(mm[1]);
			if (off < 0 || off >= frame) return false;
		}
		prev_code = t;
	}
	if (!has_call || rets === 0) return false;
	const ldp_frames: number[] = [];
	for (let i = start + 1; i < end; i++) if (text(i) === LDP_FRAME) ldp_frames.push(i);
	if (ldp_frames.length !== rets) return false;

	// The prologue: lines before the first label or branch.
	let prologue_end = end;
	for (let i = body; i < end; i++) {
		const t = text(i);
		if (LABEL_RE.test(t) || /^(b|b\.\w+|cbn?z|tbn?z|br|ret|bl|blr|svc)\b/.test(t)) {
			prologue_end = i;
			break;
		}
	}
	// Frame stores: offset ranges written, and the candidate prologue stores.
	const writes: { line: number; off: number; size: number }[] = [];
	const loads = new Map<number, number[]>();
	const ldps: { line: number; off: number; a: string; b: string }[] = [];
	for (let i = body; i < end; i++) {
		const t = text(i);
		const mm = MEM_RE.exec(t);
		if (!mm) continue;
		const off = mm[1] === undefined ? 0 : Number(mm[1]);
		const m = /^(\w+)\s+([xwsdqb]\d+|xzr|wzr)(?:, ([xwsdqb]\d+|xzr|wzr))?/.exec(t);
		if (!m) return false;
		if (m[1].startsWith("st")) {
			writes.push({ line: i, off, size: store_bytes(m[1], m[2]) });
			continue;
		}
		if (t === `ldr ${m[2]}, [x29, #${off}]` && m[2][0] === "x") {
			const list = loads.get(off);
			if (list) list.push(i);
			else loads.set(off, [i]);
		}
		if (t === `ldp ${m[2]}, ${m[3]}, [x29, #${off}]` && m[2][0] === "x" && m[3]?.[0] === "x") {
			ldps.push({ line: i, off, a: m[2], b: m[3] });
		}
	}
	const in_loop = (i: number): boolean => loop_ranges.some(([a, b]) => a < i && i < b);
	type Cand = { off: number; store: number; src: string; reg?: string };
	const cands = new Map<number, Cand>();
	for (const w of writes) {
		if (w.size !== 8 || w.line >= prologue_end) continue;
		const t = text(w.line);
		const m = /^str (x\d+), \[x29, #(\d+)\]$/.exec(t);
		if (!m || Number(m[2]) !== w.off) continue;
		// The only write to the slot's bytes.
		if (writes.some((o) => o !== w && o.off < w.off + 8 && w.off < o.off + o.size)) continue;
		// xA still holds its entry value at the store.
		const num = m[1].slice(1);
		let clobbered = false;
		for (let i = start + 1; i < w.line; i++) {
			const ti = text(i);
			const d = /^(\w+)\s+([xw]\d+)(?:, ([xw]\d+))?/.exec(ti);
			if (!d) continue;
			if (/^(str\w*|stp|cmp|cmn|tst|ccmp)$/.test(d[1])) continue;
			if (d[2].slice(1) === num || (d[1] === "ldp" && d[3]?.slice(1) === num)) {
				clobbered = true;
				break;
			}
		}
		if (clobbered || !out_of_reach(w.off, taken_addresses, objects)) continue;
		cands.set(w.off, { off: w.off, store: w.line, src: m[1] });
	}
	// Profitability per slot: count its loads (an ldp over two candidates
	// counts for both).
	const uses = new Map<number, { total: number; looped: number }>();
	const bump = (off: number, line: number): void => {
		const u = uses.get(off) ?? { total: 0, looped: 0 };
		u.total++;
		if (in_loop(line)) u.looped++;
		uses.set(off, u);
	};
	for (const [off, list] of loads) {
		if (!cands.has(off)) continue;
		for (const l of list) bump(off, l);
	}
	for (const p of ldps) {
		if (cands.has(p.off) && cands.has(p.off + 8)) {
			bump(p.off, p.line);
			bump(p.off + 8, p.line);
		}
	}
	const chosen: Cand[] = [];
	for (const c of cands.values()) {
		const u = uses.get(c.off);
		if (!u || u.looped === 0 || u.total < 2) continue;
		const reg = CALLEE_SAVED.find((r) => !used.has(r));
		if (!reg) break;
		used.add(reg);
		c.reg = reg;
		chosen.push(c);
	}
	// Written locals: a slot whose every access is a whole 64-bit
	// `str`/`ldr` lives in the register outright (no store kept).
	const locals: Local[] = [];
	const unreachable = mutable_slots_on ? unreachable_slots(lines, start, body, end) : null;
	if (unreachable) {
		const taken = new Set(chosen.map((c) => c.off));
		const found = local_slots(lines, body, end, true).filter(
			(l) => !taken.has(l.off) && unreachable(l.off),
		);
		// One save and one restore per call of the function: worth it only
		// for a slot a loop keeps coming back to (accesses on a straight
		// path are often a rarely-run arm, such as a buffer's grow path).
		// An access every iteration of a calling loop reaches is worth it
		// alone, and counts for more than any number a forward branch may
		// skip. Without a call in the loop, a scratch register holds the
		// slot for free (asm_slot_scratch.ts).
		const calling = loop_ranges.filter(([a, b]) => {
			for (let i = a; i < b; i++) if (/^bl\b/.test(text(i))) return true;
			return false;
		});
		const steady = (i: number): boolean =>
			calling.some(
				([a, b]) => a < i && i < b && !skips.some(([s, e]) => a < s && s < i && i < e && e <= b),
			);
		const scores = new Map<Local, number>();
		for (const l of found) {
			const looped = l.lines.filter(in_loop);
			scores.set(l, looped.length + (looped.some(steady) ? 1000 : 0));
		}
		const score = (l: Local): number => scores.get(l)!;
		found.sort((a, b) => score(b) - score(a));
		for (const l of found) {
			if (score(l) < 2) continue;
			const reg = CALLEE_SAVED.find((r) => !used.has(r));
			if (!reg) break;
			used.add(reg);
			l.reg = reg;
			locals.push(l);
		}
	}
	if (chosen.length === 0 && locals.length === 0) return false;
	const by_off = new Map(chosen.map((c) => [c.off, c]));
	const local_regs = new Map(locals.map((l) => [l.off, l.reg!]));
	const word = (op: string, reg: string, off: number, line: number): string => {
		const c = by_off.get(off);
		// A chosen slot is only read here: its one store is in the prologue.
		const home = local_regs.get(off) ?? (c && line > c.store ? c.reg : undefined);
		if (!home) return `${op} ${reg}, [x29, #${off}]`;
		if (op === "ldr") return `mov ${reg}, ${home}`;
		return reg === "xzr" ? `mov ${home}, #0` : `mov ${home}, ${reg}`;
	};
	const split = new Set<number>();
	for (const l of locals) {
		for (const i of l.lines) {
			if (split.has(i)) continue;
			split.add(i);
			const pair = PAIR_RE.exec(text(i));
			if (pair) {
				const op = pair[1] === "ldp" ? "ldr" : "str";
				const off = Number(pair[4]);
				lines[i] = `${word(op, pair[2], off, i)}\n${word(op, pair[3], off + 8, i)}`;
			} else {
				const m = /^(str|ldr) (x\d+|xzr), /.exec(text(i))!;
				lines[i] = word(m[1], m[2], l.off, i);
			}
		}
	}
	// Rewrite loads (they all sit after their prologue store).
	for (const [off, list] of loads) {
		const c = by_off.get(off);
		if (!c) continue;
		for (const l of list) {
			if (l < c.store) continue;
			const m = /^ldr (x\d+), /.exec(text(l))!;
			lines[l] = `mov ${m[1]}, ${c.reg}`;
		}
	}
	for (const p of ldps) {
		if (split.has(p.line)) continue;
		const ca = by_off.get(p.off);
		const cb = by_off.get(p.off + 8);
		if (!ca || !cb || p.line < ca.store || p.line < cb.store) continue;
		lines[p.line] = `mov ${p.a}, ${ca.reg}\nmov ${p.b}, ${cb.reg}`;
	}
	for (const c of chosen) {
		lines[c.store] = `${text(c.store)}\nmov ${c.reg}, ${c.src}`;
	}
	// Saves after the frame record push, restores before each frame pop
	// (reverse order).
	const regs = [...chosen.map((c) => c.reg!), ...locals.map((l) => l.reg!)];
	const saves = regs.map((r) => `str ${r}, [sp, #-16]!`).join("\n");
	const restores = regs
		.slice()
		.reverse()
		.map((r) => `ldr ${r}, [sp], #16`)
		.join("\n");
	lines[start] = `${text(start)}\n${saves}`;
	for (const l of ldp_frames) lines[l] = `${restores}\n${text(l)}`;
	return true;
}

export function keep_call_slots_in_registers(code: string): string {
	return join_lines(keep_call_slots_in_registers_lines(split_lines(code)));
}

/** keep_call_slots_in_registers over lines: returns `input` itself when nothing changed. */
export function keep_call_slots_in_registers_lines(input: string[]): string[] {
	if (!call_slot_regs_on) return input;
	const lines = input.slice();
	const entries = function_entries(lines);
	let any = false;
	for (let c = 0; c < entries.length; c++) {
		const end = c + 1 < entries.length ? entries[c + 1] : lines.length;
		if (rewrite_function(lines, entries[c], end)) any = true;
	}
	return any ? lines : input;
}
