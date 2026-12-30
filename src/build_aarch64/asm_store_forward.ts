import { is_conditional_branch, line_ends_straight_line, line_op } from "./asm_classify.ts";
import type { AsmInstruction, Operand } from "./asm_ir.ts";
import { exact_defs } from "./asm_liveness.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Store-to-load forwarding at the same address.
 *
 *     str x0, [x9, x12, lsl #3]      // count.set(k, …)
 *     ldr x0, [x9, x12, lsl #3]      // count.at(k) — reads what was just stored
 *
 * A load from exactly the address text of the most recent store takes the
 * stored register instead of going to memory: the load is deleted (same
 * register) or becomes a register move.
 *
 * Soundness — the value in memory is still the stored one when, between
 * the store and the load:
 * - no instruction writes memory: any memory operand other than a plain
 *   load's (stores, pairs, atomics, prefetch-likes), and any call, ends the
 *   scan — no aliasing reasoning is needed;
 * - the store's register and every register in the address keep their
 *   values (exact defs, write-back bases included), so the address names
 *   the same location and the register still holds the stored bits;
 * - control stays on the straight line: labels, directives, unconditional
 *   branches, returns and unparsed lines end the scan. A conditional
 *   branch does not: its fall-through is the same straight line.
 * Width: the load must match the store's width and register family, and
 * the replacement reproduces the load's extension exactly — `mov wD, wT`
 * and the byte/half `and` masks zero-extend like `ldr w`/`ldrb`/`ldrh`,
 * and `sxtw`/`sxth`/`sxtb` sign-extend like `ldrsw`/`ldrsh`/`ldrsb`;
 * a same-register 32-bit (w or s) reload is left alone, since deleting it
 * would skip the zeroing of the upper bits.
 */

let store_forward_on = true;

export function store_forward_enabled(): boolean {
	return store_forward_on;
}

export function set_store_forward_enabled(enabled: boolean): void {
	store_forward_on = enabled;
}

const STORE_RE = /^(str|strb|strh) ([wxds])(\d+), (\[[^\]!]*\])$/;
// A 64-bit load is an origin too: a later load of the same address takes
// its register (x only — a d register does not survive a call's
// caller-saved clobber any differently, but the float side has its own
// duplicate-load pass).
const LOAD_ORIGIN_RE = /^(ldr) (x)(\d+), (\[[^\]!]*\])$/;
const LABEL_RE = /^(?:[A-Za-z_.$][\w.$]*|\d+):/;
// A conditional branch that is not taken changes nothing: the scan goes on
// down its fall-through, which nothing else enters before the next label.
const PLAIN_LOADS = new Set([
	"ldr",
	"ldrb",
	"ldrh",
	"ldrsw",
	"ldrsb",
	"ldrsh",
	"ldur",
	"ldurb",
	"ldurh",
	"ldp",
]);

/** The 64-bit register-file name of a register operand, for clobber checks
 *  (`w5` → `x5`, `s3` → `d3`). */
function family(r: string): string {
	if (/^w\d+$/.test(r)) return `x${r.slice(1)}`;
	if (/^[sqhb]\d+$/.test(r)) return `d${r.slice(1)}`;
	return r;
}

function writes_any(instr: AsmInstruction, watched: Set<string>): boolean {
	for (const d of exact_defs(instr)) if (watched.has(family(d))) return true;
	for (const o of instr.operands) {
		if (o.kind === "mem" && o.writeback !== undefined && watched.has(o.base)) return true;
	}
	return false;
}

/** Bytes per register for a frame store's data operand. */
function reg_bytes(name: string): number {
	if (/^[xd]\d+$/.test(name) || name === "xzr") return 8;
	if (/^[ws]\d+$/.test(name) || name === "wzr") return 4;
	if (/^q\d+$/.test(name)) return 16;
	return 0;
}

/** The byte range `[lo, hi)` a store writes when it addresses the frame as
 *  `[x29, #k]` (no write-back, no register offset); undefined otherwise.
 *  Two frame stores at disjoint ranges cannot alias: x29 is fixed for the
 *  whole body. */
function frame_store_range(ins: AsmInstruction): [number, number] | undefined {
	const op = ins.op;
	if (!/^(str|strb|strh|stur|stp)$/.test(op)) return undefined;
	const mem = ins.operands.find((o) => o.kind === "mem");
	if (!mem || mem.kind !== "mem" || mem.base !== "x29" || mem.writeback !== undefined) {
		return undefined;
	}
	if (mem.scale || (mem.offset !== undefined && mem.offset.kind !== "imm")) return undefined;
	const k = mem.offset?.kind === "imm" ? Number(mem.offset.value) : 0;
	const r0 = ins.operands[0];
	if (r0.kind !== "reg") return undefined;
	let w = op === "strb" ? 1 : op === "strh" ? 2 : reg_bytes(r0.name);
	if (w === 0) return undefined;
	if (op === "stp") w *= 2;
	return [k, k + w];
}

/** The frame bytes a 64-bit `ldr` reads, as frame_store_range gives a store's. */
function frame_load_range(ins: AsmInstruction): [number, number] | undefined {
	const mem = ins.operands.find((o) => o.kind === "mem");
	if (!mem || mem.kind !== "mem" || mem.base !== "x29" || mem.writeback !== undefined) {
		return undefined;
	}
	if (mem.scale || (mem.offset !== undefined && mem.offset.kind !== "imm")) return undefined;
	const k = mem.offset?.kind === "imm" ? Number(mem.offset.value) : 0;
	return [k, k + 8];
}

/** A pre-indexed push (`str xA, [sp, #-16]!`) writes below sp, and sp
 *  never rises above x29 inside a body: it cannot touch a `[x29, #k]`
 *  slot. */
function pushes_below_frame(ins: AsmInstruction): boolean {
	const mem = ins.operands.find((o) => o.kind === "mem");
	return (
		!!mem &&
		mem.kind === "mem" &&
		mem.base === "sp" &&
		mem.writeback === "pre" &&
		mem.offset?.kind === "imm" &&
		Number(mem.offset.value) < 0 &&
		/^(str|stp)$/.test(ins.op)
	);
}

function mem_names(o: Operand, reg: string): boolean {
	if (o.kind !== "mem") return false;
	return o.base === reg || (o.offset?.kind === "reg" && family(o.offset.name) === reg);
}

/** `forward`: a load of the value whose replacement isn't known. */
const NO_REPLACEMENT = "?";

/** The replacement for `load` of a value `store` just wrote, or null. */
function forward(st_op: string, cls: string, t: string, line: string, addr: string): string | null {
	// A sign-extending reload of a sub-word store is the extension of the
	// stored register's low bits: `str wT` + `ldrsw xD` reads back exactly
	// `sxtw xD, wT`, and likewise `strh`/`ldrsh` (sxth) and `strb`/`ldrsb`
	// (sxtb) into a w or x destination.
	if (cls === "w") {
		const sx = st_op === "strb" ? "ldrsb" : st_op === "strh" ? "ldrsh" : "ldrsw";
		const dst = st_op === "str" ? "x" : "[wx]";
		const ms = new RegExp(`^${sx} (${dst})(\\d+), (\\[[^\\]!]*\\])$`).exec(line);
		if (ms && ms[3] === addr) {
			const ext = st_op === "strb" ? "sxtb" : st_op === "strh" ? "sxth" : "sxtw";
			return `${ext} ${ms[1]}${ms[2]}, w${t}`;
		}
	}
	const want = st_op === "strb" ? "ldrb" : st_op === "strh" ? "ldrh" : "ldr";
	const m = new RegExp(`^${want} (${cls})(\\d+), (\\[[^\\]!]*\\])$`).exec(line);
	if (!m || m[3] !== addr) return null; // not a matching load
	const d = m[2];
	if (st_op === "strb") return `and w${d}, w${t}, #0xff`;
	if (st_op === "strh") return `and w${d}, w${t}, #0xffff`;
	switch (cls) {
		case "x":
			return d === t ? "" : `mov x${d}, x${t}`;
		case "w":
			return d === t ? NO_REPLACEMENT : `mov w${d}, w${t}`;
		case "d":
			return d === t ? "" : `fmov d${d}, d${t}`;
		case "s":
			return d === t ? NO_REPLACEMENT : `fmov s${d}, s${t}`;
		default:
			return NO_REPLACEMENT;
	}
}

export function forward_stores_to_loads_lines(input: string[]): string[] {
	if (!store_forward_on) return input;
	let out: string[] | null = null;
	for (let i = 0; i < input.length; i++) {
		const origin = (out ?? input)[i].trim();
		const sm = STORE_RE.exec(origin) ?? LOAD_ORIGIN_RE.exec(origin);
		if (!sm) continue;
		const [, st_op, cls, t, addr] = sm;
		// A frame store of a known constant (`mov xT, #imm` just before it)
		// keeps forwarding after xT is reused: the load becomes the `mov`.
		let imm: string | undefined;
		if (st_op === "str" && cls === "x" && /^\[x29(, #\d+)?\]$/.test(addr)) {
			let k = i - 1;
			while (k >= 0 && (out ?? input)[k].trim() === "") k--;
			const mv =
				k >= 0
					? new RegExp(`^mov x${t}, (#-?(?:0x[0-9a-fA-F]+|\\d+))$`).exec((out ?? input)[k].trim())
					: null;
			if (mv) imm = mv[1];
		}
		let t_lost = false;
		const is_load = st_op === "ldr";
		// Byte/half stores come from w registers only.
		if ((st_op === "strb" || st_op === "strh") && cls !== "w") continue;
		const st = parse_asm_instruction_shared((out ?? input)[i], i + 1);
		if (!st) continue;
		// A load leaves the same fact a store does — the register holds
		// what the address holds — unless it overwrote part of its own
		// address.
		if (is_load && st.operands.some((o) => o.kind === "mem" && mem_names(o, `x${t}`))) continue;
		const watched = new Set<string>([family(`${cls}${t}`)]);
		// A frame-slot store's range: later stores to disjoint frame slots
		// leave it intact.
		const own = is_load ? frame_load_range(st) : frame_store_range(st);
		for (const o of st.operands) {
			if (o.kind !== "mem") continue;
			watched.add(o.base);
			if (o.offset?.kind === "reg") watched.add(family(o.offset.name));
		}
		for (let j = i + 1; j < input.length; j++) {
			const line = (out ?? input)[j].trim();
			if (line === "" || line.startsWith("//")) continue;
			const line_op_ = line_op(line);
			if (line_op_ !== null && is_conditional_branch(line_op_)) continue;
			if (LABEL_RE.test(line) || line.startsWith(".") || line_ends_straight_line(line)) break;
			let rep = forward(is_load ? "str" : st_op, cls, t, line, addr);
			if (rep !== null && t_lost) {
				const d = /^ldr x(\d+), /.exec(line);
				rep = d ? `mov x${d[1]}, ${imm}` : NO_REPLACEMENT;
			}
			if (rep !== null) {
				if (rep === NO_REPLACEMENT) break;
				out ??= input.slice();
				out[j] = rep;
				// The replacement defines its destination like the load did:
				// fall through to the clobber check on the new text.
				if (rep === "") continue;
			}
			const ins = parse_asm_instruction_shared((out ?? input)[j], j + 1);
			if (!ins) break;
			const mem = ins.operands.some((o) => o.kind === "mem");
			if (mem && !PLAIN_LOADS.has(ins.op) && !(own && pushes_below_frame(ins))) {
				const other = own ? frame_store_range(ins) : undefined;
				if (!own || !other || (other[0] < own[1] && own[0] < other[1])) break;
			}
			if (imm !== undefined && !t_lost) {
				const reg = new Set([`x${t}`]);
				const rest = new Set([...watched].filter((r) => r !== `x${t}`));
				if (writes_any(ins, rest)) break;
				if (writes_any(ins, reg)) t_lost = true;
				continue;
			}
			if (writes_any(ins, watched)) break;
		}
	}
	return forward_frame_pairs(out ?? input);
}

const FRAME_STORE_RE = /^str (x\d+|xzr), \[x29(?:, #(\d+))?\]$/;
const FRAME_PAIR_RE = /^(stp|ldp) (x\d+|xzr), (x\d+|xzr), \[x29(?:, #(\d+))?\]$/;
const FRAME_LOAD_RE = /^ldr (x\d+), \[x29(?:, #(\d+))?\]$/;

/**
 * The same for pairs in the frame, as a string's pointer and length are kept:
 *
 *     stp x0, x1, [x29, #80]              // stp x0, x1, [x29, #80]
 *     stp x21, x20, [x29, #96]            // stp x21, x20, [x29, #96]
 *     ldp x0, x1, [x29, #80]        →
 *     ldp x2, x3, [x29, #96]              mov x2, x21
 *                                         mov x3, x20
 *
 * One walk keeps the register each 8-byte frame slot is known to equal, from
 * the last store to it or load of it. What ends the scan above forgets them
 * here: labels, calls and jumps, and stores that may reach the frame; a
 * register's facts end when it is written.
 */
function forward_frame_pairs(input: string[]): string[] {
	const out: string[] = [];
	let changed = false;
	const slots = new Map<number, string>();
	const forget_register = (reg: string): void => {
		for (const [k, r] of slots) if (r === reg) slots.delete(k);
	};
	for (let i = 0; i < input.length; i++) {
		const at = input[i].indexOf("//");
		const line = (at < 0 ? input[i] : input[i].slice(0, at)).trim();
		out.push(input[i]);
		if (line === "") continue;
		if (LABEL_RE.test(line) || line.startsWith(".")) {
			slots.clear();
			continue;
		}
		if (slots.size === 0 && !line.includes("[x29")) continue;
		const op = line_op(line);
		if (op !== null && is_conditional_branch(op)) continue;
		if (line_ends_straight_line(line) || op === "svc") {
			slots.clear();
			continue;
		}
		const pair = FRAME_PAIR_RE.exec(line);
		const load = pair ? null : FRAME_LOAD_RE.exec(line);
		const k = Number(pair ? (pair[4] ?? 0) : load ? (load[2] ?? 0) : 0);
		if ((pair && pair[1] === "ldp") || load) {
			const to = pair ? [pair[2], pair[3]] : [load![1]];
			const from = to.map((_, n) => slots.get(k + n * 8));
			if (from.every((r) => r !== undefined)) {
				const moves = ordered_moves(to, from as string[]);
				if (moves) {
					out.pop();
					for (const [d, r] of moves) out.push(`mov ${d}, ${r}`);
					changed = true;
				}
			}
			const kept = to.map((d, n) => (from[n] === d ? d : undefined));
			for (const [n, d] of to.entries()) if (kept[n] === undefined) forget_register(d);
			for (const [n, d] of to.entries()) if (!slots.has(k + n * 8)) slots.set(k + n * 8, d);
			continue;
		}
		const ins = parse_asm_instruction_shared(input[i], i + 1);
		if (!ins) {
			slots.clear();
			continue;
		}
		if (ins.operands.some((o) => o.kind === "mem") && !PLAIN_LOADS.has(ins.op)) {
			const range = frame_store_range(ins);
			if (range) {
				for (const s of [...slots.keys()]) if (s < range[1] && range[0] < s + 8) slots.delete(s);
			} else if (!pushes_below_frame(ins)) {
				slots.clear();
			}
		}
		for (const d of exact_defs(ins)) forget_register(family(d));
		for (const o of ins.operands) {
			if (o.kind === "mem" && o.writeback !== undefined) forget_register(o.base);
		}
		const store = FRAME_STORE_RE.exec(line);
		if (store) slots.set(Number(store[2] ?? 0), store[1]);
		if (pair) {
			slots.set(k, pair[2]);
			slots.set(k + 8, pair[3]);
		}
	}
	return changed ? out : input;
}

/** The moves that load `to` from `from`, neither overwriting the other's
 *  source; null for a swap. */
function ordered_moves(to: string[], from: string[]): [string, string][] | null {
	const moves = to.map((d, k): [string, string] => [d, from[k]]).filter(([d, r]) => d !== r);
	if (moves.length === 2 && moves[0][0] === moves[1][1]) {
		if (moves[1][0] === moves[0][1]) return null;
		moves.reverse();
	}
	return moves;
}
