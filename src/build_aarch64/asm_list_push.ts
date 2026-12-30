import { analyze_cfg, function_chunk_bounds, live_after_lines } from "./asm_cycle_dead_moves.ts";
import {
	call_free_loops,
	type Range,
	spare_registers,
	stores_spare_fields,
} from "./asm_field_licm.ts";
import { with_call_reads } from "./asm_leaf_param_regs.ts";
import { exact_defs, xw_live } from "./asm_liveness.ts";
import { code } from "./asm_loop_carry.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Pushes in a loop keep the list's length, capacity and buffer in registers.
 *
 * `out.push(x)` is a call that reads three words of the list, stores the
 * element and writes the length back, so the next push waits for that store
 * to be read again:
 *
 *     L.top:                              ldr x12, [x29, #248]   ; length
 *       …                                 ldr x13, [x29, #272]   ; capacity
 *       add x0, x29, #240                 ldr x14, [x29, #264]   ; buffer
 *       mov x1, x9                      L.top:
 *       bl _List_int_push                 …
 *       …                         →       cmp x12, x13
 *       b.lt L.top                        b.ge Lgrow_0
 *                                         str x9, [x14, x12, lsl #3]
 *                                         add x12, x12, #1
 *                                         str x12, [x29, #248]
 *                                       Lpushed_0:
 *
 * `Lgrow_0`, at the end of the function, makes the call and reads the three
 * words again. The length is still stored on every push, so memory is
 * current wherever the loop leaves and for anything else that reads it.
 *
 * With the call out of the way, a frame slot the loop reads (its counter, a
 * bound) is kept in a register the same way: stores stay, loads become moves,
 * and `Lgrow_0` reads it again. Not when the loop stores anywhere but the
 * frame: that could be a local array the slot belongs to.
 *
 * Soundness:
 * - The callee is known by its code, not its name (`push_shape`): run
 *   symbolically, its path to the first `ret` tests two words of what x0
 *   points at, stores x1 at the third plus the scaled length, and writes
 *   length + 1. On the other side of the test the original call runs.
 * - The loop makes no other call, every label in it is reached only from
 *   inside, and it is entered by falling into its head.
 * - The list is at a fixed address: in the frame, or a constant past a
 *   pointer the function was passed. Nothing else in the loop writes its
 *   words: asm_field_licm's rule for stores (stores_spare_fields) covers the
 *   ones off the frame, and frame stores are checked against it by range.
 *   Two lists are taken together only when they are apart off one base.
 * - A pointer that may be null is tested before the early loads.
 * - The registers are caller-saved, not named in the loop, and hold nothing
 *   at its entry.
 *
 * Kill-switch: `set_list_push_enabled(false)`.
 */

let list_push_on = true;

export function list_push_enabled(): boolean {
	return list_push_on;
}

export function set_list_push_enabled(enabled: boolean): void {
	list_push_on = enabled;
}

/** Where a push-shaped function finds its words, from x0, and what it stores. */
export interface PushShape {
	length: number;
	capacity: number;
	buffer: number;
	/** log2 of the element's bytes. */
	shift: number;
	/** What x0 holds at the `ret`: the list's address still, the new length,
	 *  or something else. */
	result: "self" | "length" | "other";
}

/** What a register or frame slot holds on the way through the callee. */
type Held =
	| { is: "self" }
	/** The argument, of which the low `bits` are right. */
	| { is: "value"; bits: number }
	| { is: "word"; at: number }
	| { is: "next"; at: number }
	| { is: "scaled"; at: number; shift: number }
	| { is: "element"; buffer: number; length: number; shift: number };

const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
const CALL_RE = /^bl ([\w.$]+)$/;
const MEM_RE = /^(\w+) ([xw]\w+), \[(x\d+|sp)(?:, #(-?\d+))?\]$/;
const INDEXED_RE = /^str[bh]? ([xw]\d+), \[(x\d+), (x\d+)(?:, lsl #(\d))?\]$/;
const STACK_RE =
	/^(?:stp x\d+, x\d+, \[sp, #-\d+\]!|str x\d+, \[sp, #-\d+\]!|mov x29, sp|(?:sub|add) sp, sp, #\d+)$/;
const RESTORE_RE = /^(?:ldp (x\d+), (x\d+)|ldr (x\d+)), \[sp\], #\d+$/;
const STORE_BITS: Record<string, number> = { strb: 8, strh: 16 };
const LOAD_BITS: Record<string, number> = { ldrb: 8, ldrsb: 8, ldrh: 16, ldrsh: 16, ldrsw: 32 };
const MAX_STEPS = 60;

function store_bits(op: string, reg: string): number {
	return STORE_BITS[op] ?? (reg[0] === "w" ? 32 : 64);
}

/**
 * The shape of the function whose first instruction is at or below `start`,
 * when its path to the first `ret` is exactly a push with room to spare.
 */
export function push_shape(t: string[], start: number): PushShape | null {
	const regs = new Map<string, Held>([
		["x0", { is: "self" }],
		["x1", { is: "value", bits: 64 }],
	]);
	const slots = new Map<number, Held>();
	let compared: [Held | undefined, Held | undefined] | null = null;
	let tested: { length: number; capacity: number } | null = null;
	let stored: { buffer: number; shift: number } | null = null;
	let bumped = false;
	const set = (reg: string, held: Held | undefined): void => {
		if (held) regs.set(reg, held);
		else regs.delete(reg);
	};
	const x = (reg: string): string => `x${reg.slice(1)}`;
	const element = (reg: string, bits: number, to: Held | undefined): boolean => {
		const from = regs.get(x(reg));
		if (!tested || stored || to?.is !== "element" || to.length !== tested.length) return false;
		if (from?.is !== "value" || from.bits < bits || bits !== 8 << to.shift) return false;
		stored = { buffer: to.buffer, shift: to.shift };
		return true;
	};
	for (let i = start, steps = 0; i < t.length && steps < MAX_STEPS; i++) {
		const line = t[i];
		if (line === "" || LABEL_RE.test(line)) continue;
		steps++;
		let m: RegExpExecArray | null;
		if (line === "ret") {
			if (!tested || !stored || !bumped) return null;
			const { length, capacity } = tested as { length: number; capacity: number };
			const { buffer, shift } = stored as { buffer: number; shift: number };
			if (new Set([length, capacity, buffer]).size !== 3) return null;
			const x0 = regs.get("x0")?.is;
			const result = x0 === "self" ? "self" : x0 === "next" ? "length" : "other";
			return { length, capacity, buffer, shift, result };
		}
		if (STACK_RE.test(line)) continue;
		if ((m = RESTORE_RE.exec(line))) {
			for (const r of [m[1], m[2], m[3]]) if (r) regs.delete(r);
			continue;
		}
		if ((m = /^b ([\w.$]+)$/.exec(line))) {
			const to = t.indexOf(`${m[1]}:`, i);
			if (to < 0) return null;
			i = to;
			continue;
		}
		if ((m = /^cmp (x\d+), (x\d+)$/.exec(line))) {
			compared = [regs.get(m[1]), regs.get(m[2])];
			continue;
		}
		if (/^b\.ge [\w.$]+$/.test(line)) {
			const a = compared?.[0];
			const b = compared?.[1];
			if (tested || a?.is !== "word" || b?.is !== "word") return null;
			tested = { length: a.at, capacity: b.at };
			continue;
		}
		if ((m = /^mov ([xw])(\d+), ([xw])(\d+)$/.exec(line))) {
			const from = regs.get(`x${m[4]}`);
			if (m[1] === "x") set(`x${m[2]}`, m[3] === "x" ? from : undefined);
			else {
				const bits = from?.is === "value" ? Math.min(from.bits, 32) : 0;
				set(`x${m[2]}`, bits ? { is: "value", bits } : undefined);
			}
			continue;
		}
		if ((m = /^lsl (x\d+), (x\d+), #(\d+)$/.exec(line))) {
			const from = regs.get(m[2]);
			set(
				m[1],
				from?.is === "word" ? { is: "scaled", at: from.at, shift: Number(m[3]) } : undefined,
			);
			continue;
		}
		if ((m = /^add (x\d+), (x\d+), #(\d+)$/.exec(line))) {
			const from = regs.get(m[2]);
			set(m[1], from?.is === "word" && m[3] === "1" ? { is: "next", at: from.at } : undefined);
			continue;
		}
		if ((m = /^add (x\d+), (x\d+), (x\d+)(?:, lsl #(\d+))?$/.exec(line))) {
			const a = regs.get(m[2]);
			const b = regs.get(m[3]);
			let to: Held | undefined;
			if (a?.is === "word" && b) {
				if (b.is === "scaled" && !m[4]) {
					to = { is: "element", buffer: a.at, length: b.at, shift: b.shift };
				} else if (b.is === "word") {
					to = { is: "element", buffer: a.at, length: b.at, shift: Number(m[4] ?? 0) };
				}
			}
			set(m[1], to);
			continue;
		}
		if ((m = INDEXED_RE.exec(line))) {
			const a = regs.get(m[2]);
			const b = regs.get(m[3]);
			if (a?.is !== "word" || b?.is !== "word") return null;
			const to: Held = { is: "element", buffer: a.at, length: b.at, shift: Number(m[4] ?? 0) };
			if (!element(m[1], store_bits(line.split(" ")[0], m[1]), to)) return null;
			continue;
		}
		if ((m = MEM_RE.exec(line))) {
			const [, op, reg, base, imm] = m;
			const at = Number(imm ?? 0);
			if (op.startsWith("str")) {
				const bits = store_bits(op, reg);
				const from = regs.get(x(reg));
				if (base === "x29") {
					// A spill: only of the argument, and nothing overlapping it.
					if (from?.is !== "value") return null;
					for (const k of slots.keys()) if (Math.abs(k - at) < 8) return null;
					slots.set(at, { is: "value", bits: Math.min(from.bits, bits) });
					continue;
				}
				const to = regs.get(base);
				if (to?.is === "self") {
					if (!stored || bumped || from?.is !== "next" || bits !== 64) return null;
					if (from.at !== at || at !== tested?.length) return null;
					bumped = true;
					continue;
				}
				if (at !== 0 || !element(reg, bits, to)) return null;
				continue;
			}
			if (!op.startsWith("ldr")) return null;
			if (base === "x29") {
				const from = slots.get(at);
				const bits = LOAD_BITS[op] ?? (reg[0] === "w" ? 32 : 64);
				set(
					x(reg),
					from?.is === "value" ? { is: "value", bits: Math.min(from.bits, bits) } : undefined,
				);
				continue;
			}
			if (op !== "ldr" || reg[0] !== "x" || regs.get(base)?.is !== "self") return null;
			if (bumped && at === tested?.length) return null;
			set(reg, { is: "word", at });
			continue;
		}
		return null;
	}
	return null;
}

/** A list's address: `offset` past a register the loop leaves alone, or past
 *  the pointer in a frame slot. */
interface Place {
	reg: string;
	slot: number | null;
	offset: number;
}

function place_key(p: Place): string {
	return `${p.reg},${p.slot},${p.offset}`;
}

interface Site {
	at: number;
	shape: PushShape;
	place: Place;
}

const FRAME_RE = /^(\w+) (.*?), \[x29(?:, #(-?\d+))?\]$/;

/** The frame bytes line `t` reads or writes, [from, to). */
function frame_bytes(t: string): { from: number; to: number; store: boolean } | null {
	const m = FRAME_RE.exec(t);
	if (!m) return null;
	const pair = m[1].endsWith("p");
	const c = m[2][0];
	let size = c === "q" ? 16 : c === "w" || c === "s" ? 4 : 8;
	if (m[1].endsWith("b")) size = 1;
	else if (m[1].endsWith("h")) size = 2;
	else if (m[1].endsWith("sw")) size = 4;
	const from = Number(m[3] ?? 0);
	return { from, to: from + size * (pair ? 2 : 1), store: m[1].startsWith("st") };
}

function overlaps(a: { from: number; to: number }, from: number, to: number): boolean {
	return a.from < to && from < a.to;
}

function defs(line: string): string[] | null {
	const instr = parse_asm_instruction_shared(line, 0);
	return instr ? Array.from(exact_defs(instr), (d) => d.replace(/^w/, "x")) : null;
}

/** Frame slots and registers that hold a pointer the function was passed:
 *  written once, on the way in, from an argument register. */
function passed_pointers(t: string[]): { slots: Set<number>; regs: Set<string> } {
	const held = new Set(["x0", "x1", "x2", "x3", "x4", "x5", "x6", "x7", "x8"]);
	const slots = new Set<number>();
	const regs = new Set<string>();
	let started = false;
	for (const line of t) {
		if (line === "" || /^\.|=/.test(line)) continue;
		if (LABEL_RE.test(line)) {
			if (started) break;
			continue;
		}
		started = true;
		if (/^(?:b|bl|blr|br|ret|cbn?z|tbn?z)\b/.test(line)) break;
		const mov = /^mov (x\d+), (x\d+)$/.exec(line);
		if (mov) {
			if (held.has(mov[2])) {
				held.add(mov[1]);
				if (/^x(?:19|2\d)$/.test(mov[1])) regs.add(mov[1]);
			} else held.delete(mov[1]);
			continue;
		}
		const store = /^st[rp] (x\d+)(?:, (x\d+))?, \[x29(?:, #(\d+))?\]$/.exec(line);
		if (store) {
			const at = Number(store[3] ?? 0);
			if (held.has(store[1])) slots.add(at);
			if (store[2] && held.has(store[2])) slots.add(at + 8);
			continue;
		}
		const d = defs(line);
		if (!d) break;
		for (const r of d) held.delete(r);
	}
	const writes = t.map(frame_bytes).filter((f) => f?.store);
	for (const s of slots) {
		if (writes.filter((w) => overlaps(w!, s, s + 8)).length !== 1) slots.delete(s);
	}
	// Written once: the epilogue's reload from the stack aside.
	for (const r of regs) {
		let n = 0;
		for (const line of t) {
			if (!line.includes(r) || LABEL_RE.test(line) || /\[sp\], #/.test(line)) continue;
			if (defs(line)?.includes(r)) n++;
		}
		if (n !== 1) regs.delete(r);
	}
	return { slots, regs };
}

/** Where the call at `at` finds its list, or null when that may move. */
function place_of(t: string[], loop: Range, at: number, written: Set<string>): Place | null {
	let reg = "x0";
	let offset = 0;
	for (let i = at - 1; i > loop.head; i--) {
		const line = t[i];
		if (line === "") continue;
		if (LABEL_RE.test(line)) break;
		const d = defs(line);
		if (!d) return null;
		if (!d.includes(reg)) continue;
		const m = /^(?:add x\d+, (x\d+), #(\d+)|mov x\d+, (x\d+))$/.exec(line);
		if (m) {
			reg = m[1] ?? m[3];
			offset += Number(m[2] ?? 0);
			if (reg === "x29" || !written.has(reg)) break;
			continue;
		}
		const load = /^ldr x\d+, \[x29(?:, #(\d+))?\]$/.exec(line);
		return load ? { reg: "x29", slot: Number(load[1] ?? 0), offset } : null;
	}
	if (reg !== "x29" && written.has(reg)) return null;
	return { reg, slot: null, offset };
}

function header_end(s: Site): number {
	return Math.max(s.shape.length, s.shape.capacity, s.shape.buffer) + 8;
}

/** One loop's rewrite, or null when it stays. */
function rewrite_loop(
	lines: string[],
	loop: Range,
	shapes: Map<string, PushShape | null>,
	next_id: () => number,
): string[] | null {
	const t = lines.map(code);
	const written = new Set<string>();
	const sites: Site[] = [];
	for (let i = loop.head + 1; i <= loop.back; i++) {
		if (t[i] === "" || LABEL_RE.test(t[i])) continue;
		const call = CALL_RE.exec(t[i]);
		if (call) {
			sites.push({ at: i, shape: shapes.get(call[1])!, place: null as unknown as Place });
			continue;
		}
		const d = defs(t[i]);
		if (!d || /\bsp\b/.test(t[i])) return null;
		for (const r of d) written.add(r);
	}
	if (sites.length === 0 || !stores_spare_fields(t, loop)) return null;
	const frame: { from: number; to: number; store: boolean; line: number }[] = [];
	for (let i = loop.head + 1; i <= loop.back; i++) {
		if (!/\bx29\b/.test(t[i])) continue;
		const bytes = frame_bytes(t[i]);
		if (bytes) frame.push({ ...bytes, line: i });
		else if (!/^add x\d+, x29, #\d+$/.test(t[i])) return null;
	}

	// Lists by place, all off one base and apart from each other.
	const lists = new Map<string, Site>();
	let pointers: { slots: Set<number>; regs: Set<string> } | null = null;
	for (const s of sites) {
		const place = place_of(t, loop, s.at, written);
		if (!place || place.offset + header_end(s) > 4000 * 8) return null;
		s.place = place;
		if (place.slot !== null || place.reg !== "x29") {
			pointers ??= passed_pointers(t);
			if (place.slot === null ? !pointers.regs.has(place.reg) : !pointers.slots.has(place.slot)) {
				return null;
			}
		} else {
			const from = place.offset;
			const to = from + header_end(s);
			if (frame.some((f) => f.store && overlaps(f, from, to))) return null;
		}
		const key = place_key(place);
		const seen = lists.get(key);
		if (seen) {
			if (seen.shape !== s.shape) return null;
		} else {
			lists.set(key, s);
		}
	}
	const all = [...lists.values()];
	for (const a of all) {
		if (a.place.reg !== all[0].place.reg || a.place.slot !== all[0].place.slot) return null;
		for (const b of all) {
			if (a === b) continue;
			if (
				a.place.offset < b.place.offset + header_end(b) &&
				b.place.offset < a.place.offset + header_end(a)
			) {
				return null;
			}
		}
	}

	const a = analyze_cfg(lines.join("\n"));
	if (!a) return null;
	const after = live_after_lines(a);
	// Calls whose x0 something reads after (a `ret` counts as reading it).
	const read = new Set<Site>();
	for (const s of sites) {
		const live = after[s.at];
		if (!live) return null;
		if (!xw_live(live, "x0") || s.shape.result === "self") continue;
		if (s.shape.result === "other") return null;
		read.add(s);
	}
	// asm_large_frame.ts works in the scratch pair.
	const spare = spare_registers(a, t, loop).filter((r) => r !== "x16" && r !== "x17");
	if (spare.length < all.length * 3) return null;

	const held = new Map<Site, { length: string; capacity: string; buffer: string }>();
	const loads: string[] = [];
	const { reg: base, slot } = all[0].place;
	for (const s of all) {
		const r = { length: spare.shift()!, capacity: spare.shift()!, buffer: spare.shift()! };
		held.set(s, r);
		let from = base;
		if (slot !== null) {
			from = r.buffer;
			loads.push(`ldr ${from}, [x29, #${slot}]`);
		}
		const { offset } = s.place;
		loads.push(`ldr ${r.length}, [${from}, #${offset + s.shape.length}]`);
		loads.push(`ldr ${r.capacity}, [${from}, #${offset + s.shape.capacity}]`);
		loads.push(`ldr ${r.buffer}, [${from}, #${offset + s.shape.buffer}]`);
	}
	const id = next_id();
	const before: string[] = [];
	if (slot !== null) before.push(`ldr ${held.get(all[0])!.buffer}, [x29, #${slot}]`);
	if (slot !== null || base !== "x29") {
		before.push(`cbz ${slot === null ? base : held.get(all[0])!.buffer}, Lnolist_${id}`);
	}
	before.push(...loads);
	if (slot !== null || base !== "x29") before.push(`Lnolist_${id}:`);

	// Frame slots the loop reads, the ones it also writes first.
	const out = lines.slice();
	// A store off the frame's own offsets could reach a slot through a local
	// array's address: then none is kept.
	const strays = t
		.slice(loop.head + 1, loop.back)
		.some((l) => /^(?:st|cas|swp|ldadd)/.test(l) && !FRAME_RE.test(l));
	const slots = new Map<number, { loads: number[]; stores: number[]; plain: boolean }>();
	for (const f of frame) {
		const m = /^(ldr|str) x(?:\d+|zr), /.exec(t[f.line]);
		const s = slots.get(f.from) ?? { loads: [], stores: [], plain: true };
		if (m) (m[1] === "ldr" ? s.loads : s.stores).push(f.line);
		else s.plain = false;
		slots.set(f.from, s);
	}
	const keep = [...slots].filter(
		([at, s]) =>
			!strays &&
			s.plain &&
			s.loads.length > 0 &&
			!frame.some((f) => f.from !== at && overlaps(f, at, at + 8)) &&
			!(base === "x29" && slot === null
				? all.some((l) =>
						overlaps({ from: at, to: at + 8 }, l.place.offset, l.place.offset + header_end(l)),
					)
				: false),
	);
	keep.sort((p, q) => Number(q[1].stores.length > 0) - Number(p[1].stores.length > 0));
	for (const [at, s] of keep) {
		const reg = spare.shift();
		if (!reg) break;
		const load = `ldr ${reg}, [x29, #${at}]`;
		loads.push(load);
		before.push(load);
		for (const i of s.loads) out[i] = `mov ${/x\d+/.exec(t[i])![0]}, ${reg}`;
		for (const i of s.stores) out[i] = `${t[i]}\nmov ${reg}, ${/x(?:\d+|zr)/.exec(t[i])![0]}`;
	}

	const grow: string[] = [];
	for (const s of sites) {
		const r = held.get(lists.get(place_key(s.place))!)!;
		const n = next_id();
		const op =
			s.shape.shift === 0
				? "strb w1"
				: s.shape.shift === 1
					? "strh w1"
					: s.shape.shift === 2
						? "str w1"
						: "str x1";
		const scale = s.shape.shift ? `, lsl #${s.shape.shift}` : "";
		out[s.at] = [
			`cmp ${r.length}, ${r.capacity}`,
			`b.ge Lgrow_${n}`,
			`${op}, [${r.buffer}, ${r.length}${scale}]`,
			`add ${r.length}, ${r.length}, #1`,
			`str ${r.length}, [x0, #${s.shape.length}]`,
			...(read.has(s) ? [`mov x0, ${r.length}`] : []),
			`Lpushed_${n}:`,
		].join("\n");
		grow.push(`Lgrow_${n}:`, t[s.at], ...loads, `b Lpushed_${n}`);
	}
	// After the function's last instruction, which must not run on into it.
	let last = t.length - 1;
	while (last > loop.back && (t[last] === "" || t[last].startsWith("."))) last--;
	if (!/^(?:ret|b [\w.$]+)$/.test(t[last])) return null;
	out[last] = [out[last], ...grow].join("\n");
	out[loop.head] = [...before, out[loop.head]].join("\n");
	return out.flatMap((l) => (l.includes("\n") ? l.split("\n") : [l]));
}

/** list_push over lines: returns `input` itself when nothing changed. */
export function list_push_lines(input: string[]): string[] {
	if (!list_push_on) return input;
	const shapes = new Map<string, PushShape | null>();
	let all: string[] | null = null;
	let labels: Map<string, number> | null = null;
	const shape_of = (name: string): PushShape | null => {
		const seen = shapes.get(name);
		if (seen !== undefined) return seen;
		all ??= input.map(code);
		if (!labels) {
			labels = new Map();
			for (let i = 0; i < all.length; i++) {
				const m = LABEL_RE.exec(all[i]);
				if (m) labels.set(m[1], i);
			}
		}
		const at = labels.get(name);
		const shape = at === undefined ? null : push_shape(all, at);
		shapes.set(name, shape);
		return shape;
	};
	const pushes = (line: string): boolean => {
		const m = CALL_RE.exec(line);
		return !!m && shape_of(m[1]) !== null;
	};
	const has_push = (t: string[], l: Range): boolean => {
		for (let i = l.head + 1; i < l.back; i++) if (CALL_RE.test(t[i])) return true;
		return false;
	};
	const work = new Set<number>();
	for (const [start, end] of function_chunk_bounds(input)) {
		const t = input.slice(start, end).map(code);
		if (!t.some((l) => CALL_RE.test(l))) continue;
		if (call_free_loops(t, pushes).some((l) => has_push(t, l))) work.add(start);
	}
	if (work.size === 0) return input;
	let ids = 0;
	const next_id = (): number => ids++;
	return with_call_reads(input, () => {
		const out: string[] = [];
		let changed = false;
		for (const [start, end] of function_chunk_bounds(input)) {
			let chunk = input.slice(start, end);
			const tried = new Set<string>();
			while (work.has(start)) {
				const t = chunk.map(code);
				const next = call_free_loops(t, pushes).find(
					(l) => !tried.has(t[l.head]) && has_push(t, l),
				);
				if (!next) break;
				tried.add(t[next.head]);
				const moved = rewrite_loop(chunk, next, shapes, next_id);
				if (moved) {
					chunk = moved;
					changed = true;
				}
			}
			for (const l of chunk) out.push(l);
		}
		return changed ? out : input;
	});
}
