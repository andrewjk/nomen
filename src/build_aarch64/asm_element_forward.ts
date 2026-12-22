import { analyze_cfg, function_chunk_bounds, live_after_lines } from "./asm_cycle_dead_moves.ts";
import {
	call_free_loops,
	field_bases,
	type Range,
	replace_reads,
	spare_registers,
	unnamed_fp,
} from "./asm_field_licm.ts";
import { exact_defs, xw_live } from "./asm_liveness.ts";
import { code } from "./asm_loop_carry.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";
import { type ParamFields, read_param_fields } from "./param_fields.ts";

/**
 * List elements kept in registers across one loop iteration.
 *
 * Source that indexes the same element several times loads it each time:
 *
 *     p.vx.set(i, p.vx.at(i) * 0.999)
 *     p.x.set(i, p.x.at(i) + p.vx.at(i) * dt)
 *     if p.x.at(i) < 0.0 { … }
 *
 *     str d21, [x16, x6, lsl #3]         str d21, [x16, x6, lsl #3]
 *     ldr d31, [x15, x6, lsl #3]         fmov d30, d21
 *     ldr d0, [x16, x6, lsl #3]    →     ldr d31, [x15, x6, lsl #3]
 *     fmul d1, d0, d20                   fmul d1, d30, d20
 *
 * The reload waits on store-to-load forwarding, and these waits chain. Each
 * element's last stored or loaded value is tracked through the body; a load
 * that finds its element known reads a spare register instead.
 *
 * Tracking: an element is `[xB, xI, lsl #3]` with xB fixed in the loop.
 * - Writing xI forgets its elements.
 * - A store to another element forgets what it might overwrite: everything,
 *   except elements of a different Buffer of the same parameter, which owns
 *   separate memory (param_fields.ts's starred offsets). A store to the
 *   function's own frame forgets nothing when no frame address is ever
 *   taken, and otherwise spares only those Buffers' elements (a fixed array
 *   on the frame is indexed the same way). Any other store forgets all.
 * - At a label, what every way in agrees on survives (the same store or
 *   load on each). A label reached from below starts empty.
 * - The loop makes no call (call_free_loops).
 *
 * The spare holds the value from the line after the store or load, and is a
 * caller-saved register the loop (for FP, the function) never names, so it
 * still holds it at every reload the tracking allows.
 *
 * Float arithmetic whose inputs the loop never writes (`9.8 * dt`) moves
 * before the loop on the way: it can't trap, and its result goes to a spare.
 *
 * Kill-switch: `set_element_forward_enabled(false)`.
 */

let element_forward_on = true;

export function element_forward_enabled(): boolean {
	return element_forward_on;
}

export function set_element_forward_enabled(enabled: boolean): void {
	element_forward_on = enabled;
}

const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
/** The op up to the space: `b\b` would match the `b` of `b.lt`. */
const JUMP_RE = /^(b|b\.\w+|b[a-z]{2}|cbn?z|tbn?z) .*?([A-Za-z_.$][\w.$]*)$/;
const ELEMENT_RE = /^(ldr|str) ([xd])(\d+|zr), \[(x\d+), (x\d+), lsl #3\]$/;
const FRAME_STORE_RE = /^(?:str|stur|stp|strb|strh) [^[]*\[(?:sp|x29)[\],]/;
const STORE_RE = /^(?:st\w+|ld(?:add|clr|eor|set|[su]m(?:ax|in))\w*|swp\w*|cas\w*|dc)\b/;
const CALL_RE = /^(?:bl|blr|br|svc)\b/;
const FRAME_USE_RE =
	/^(?:(?:ld|st)\w+ [^[]*\[(?:sp|x29)(?:, #-?\d+)?\](?:!|, #\d+)?|(?:add|sub) sp, sp, #\d+|mov (?:x29, sp|sp, x29))$/;
const FP_OP_RE =
	/^(fadd|fsub|fmul|fdiv|fnmul|fneg|fabs|fmadd|fmsub|fnmadd|fnmsub) d(\d+), ([d\d, ]+)$/;

interface Value {
	/** The line that stored or loaded it. */
	line: number;
	fp: boolean;
	reg: string;
	base: string;
	index: string;
}

type State = Map<string, Value>;

/** Registers (x names) and FP registers written in the loop, or null when a
 *  line can't be read. */
function written_in(t: string[], loop: Range): Set<string> | null {
	const out = new Set<string>();
	for (let i = loop.head + 1; i <= loop.back; i++) {
		if (t[i] === "" || LABEL_RE.test(t[i])) continue;
		const instr = parse_asm_instruction_shared(t[i], 0);
		if (!instr) return null;
		for (const d of exact_defs(instr)) {
			const m = /^([a-z])(\d+)/.exec(d);
			if (m) out.add(m[1] === "x" || m[1] === "w" ? `x${m[2]}` : `d${m[2]}`);
		}
	}
	return out;
}

/** Whether no instruction puts an address inside the function's frame in a
 *  register, so that only x29- and sp-relative accesses reach it. */
function frame_is_private(t: string[]): boolean {
	return t.every((l) => !/\b(?:x29|sp)\b/.test(l) || FRAME_USE_RE.test(l));
}

/** Fixed registers that hold a Buffer's data pointer: register → which
 *  field of which parameter. Equal only for the same field. */
function owned_bases(
	t: string[],
	loop: Range,
	facts: Map<string, ParamFields>,
	written: Set<string>,
): Map<string, { param: ParamFields; offset: number }> {
	const out = new Map<string, { param: ParamFields; offset: number }>();
	if (facts.size === 0) return out;
	const bases = field_bases(t, facts);
	// The straight line above the header, up to anything that could change a
	// header: two loads around a swap of the lists see the same pointer.
	const seen = new Set<string>();
	for (let i = loop.head - 1; i >= 0; i--) {
		if (t[i] === "") continue;
		if (LABEL_RE.test(t[i])) break;
		if (CALL_RE.test(t[i])) break;
		if (STORE_RE.test(t[i]) && !FRAME_STORE_RE.test(t[i])) break;
		if (JUMP_RE.test(t[i])) continue; // only falls through to the loop
		const instr = parse_asm_instruction_shared(t[i], 0);
		if (!instr) break;
		const load = /^ldr (x\d+), \[(x\d+), #(\d+)\]$/.exec(t[i]);
		if (load && !seen.has(load[1]) && !written.has(load[1])) {
			const param = bases.get(load[2]);
			const offset = Number(load[3]);
			if (param?.owned.has(offset)) out.set(load[1], { param, offset });
		}
		for (const d of exact_defs(instr)) seen.add(d.replace(/^w/, "x"));
	}
	return out;
}

/** Whether a loop has float arithmetic, or loads an element it already
 *  touched. */
function has_work(t: string[], loop: Range): boolean {
	const seen = new Set<string>();
	for (let i = loop.head + 1; i < loop.back; i++) {
		if (FP_OP_RE.test(t[i])) return true;
		const e = ELEMENT_RE.exec(t[i]);
		if (!e) continue;
		if (e[1] === "ldr" && seen.has(`${e[4]},${e[5]}`)) return true;
		seen.add(`${e[4]},${e[5]}`);
	}
	return false;
}

function rewrite_loop(
	lines: string[],
	loop: Range,
	facts: Map<string, ParamFields>,
): string[] | null {
	const t = lines.map(code);
	if (!has_work(t, loop)) return null;
	const written = written_in(t, loop);
	if (!written || t.slice(loop.head, loop.back).some((l) => CALL_RE.test(l))) return null;
	const private_frame = frame_is_private(t);
	const owned = owned_bases(t, loop, facts, written);
	const apart = (a: string, b: string): boolean => {
		const x = owned.get(a);
		const y = owned.get(b);
		return !!x && !!y && x.param === y.param && x.offset !== y.offset;
	};

	const label_at = new Map<string, number>();
	for (let i = loop.head; i <= loop.back; i++) {
		const l = LABEL_RE.exec(t[i]);
		if (l) label_at.set(l[1], i);
	}
	const from_below = new Set<string>();
	for (let i = loop.head; i <= loop.back; i++) {
		const j = JUMP_RE.exec(t[i]);
		if (j && (label_at.get(j[2]) ?? Infinity) <= i) from_below.add(j[2]);
	}
	const arriving = new Map<string, State[]>();
	const uses = new Map<Value, number[]>();
	let state: State | null = new Map();
	for (let i = loop.head + 1; i < loop.back; i++) {
		const line = t[i];
		if (line === "") continue;
		const l = LABEL_RE.exec(line);
		if (l) {
			const ways = arriving.get(l[1]) ?? [];
			if (state) ways.push(state);
			if (from_below.has(l[1]) || ways.length === 0) state = new Map();
			else {
				state = new Map(ways[0]);
				for (const [key, v] of ways[0]) {
					if (!ways.every((w) => w.get(key) === v)) state.delete(key);
				}
			}
			continue;
		}
		const j = JUMP_RE.exec(line);
		if (j) {
			if (state) {
				const list = arriving.get(j[2]);
				if (list) list.push(new Map(state));
				else arriving.set(j[2], [new Map(state)]);
			}
			if (j[1] === "b") state = null;
			continue;
		}
		if (/^ret\b/.test(line)) {
			state = null;
			continue;
		}
		if (!state) continue;
		const e = ELEMENT_RE.exec(line);
		const key = e ? `${e[4]},${e[5]}` : "";
		const value: Value | null =
			e && !written.has(e[4]) && e[3] !== "zr"
				? { line: i, fp: e[2] === "d", reg: `${e[2]}${e[3]}`, base: e[4], index: e[5] }
				: null;
		if (STORE_RE.test(line)) {
			const frame = FRAME_STORE_RE.test(line);
			if (frame && private_frame) continue;
			for (const [k, v] of state) {
				if (!(frame ? owned.has(v.base) : e && apart(v.base, e[4]))) state.delete(k);
			}
			if (value) state.set(key, value);
			continue;
		}
		if (value) {
			const known = state.get(key);
			if (known && known.fp === value.fp) {
				const list = uses.get(known);
				if (list) list.push(i);
				else uses.set(known, [i]);
			}
		}
		const instr = parse_asm_instruction_shared(line, 0)!;
		for (const d of exact_defs(instr)) {
			const x = d.replace(/^w/, "x");
			for (const [k, v] of state) if (v.index === x) state.delete(k);
		}
		if (value && value.reg !== value.index && !state.has(key)) state.set(key, value);
	}

	const out = lines.slice();
	const before: string[] = [];
	const fp = unnamed_fp(t);
	const a = uses.size ? analyze_cfg(lines.join("\n")) : null;
	const gpr = a ? spare_registers(a, t, loop) : [];
	const spares = new Map<number, string>();
	for (const [value, at] of uses) {
		let spare: string;
		if (value.fp) {
			const n = fp.shift();
			if (n === undefined) continue;
			spare = `d${n}`;
			written.add(spare);
		} else {
			const r = gpr.shift();
			if (!r) continue;
			spare = r;
		}
		const move = value.fp ? "fmov" : "mov";
		spares.set(value.line, spare);
		for (const i of at) {
			const reg = /^ldr (\w+),/.exec(t[i])![1];
			if (value.fp && replace_reads(out, i + 1, reg.slice(1), Number(spare.slice(1)))) out[i] = "";
			else out[i] = `${move} ${reg}, ${spare}`;
		}
	}
	for (let i = loop.head + 1; i < loop.back; i++) {
		const op = FP_OP_RE.exec(code(out[i]));
		if (!op || fp.length === 0) continue;
		if ([...op[3].matchAll(/d(\d+)/g)].some((m) => written.has(`d${m[1]}`))) continue;
		const n = fp[0];
		if (!replace_reads(out, i + 1, op[2], n)) continue;
		fp.shift();
		before.push(`${op[1]} d${n}, ${op[3]}`);
		out[i] = "";
	}
	if (before.length === 0 && spares.size === 0) return null;
	const result: string[] = [];
	for (let i = 0; i < out.length; i++) {
		if (i === loop.head) result.push(...before);
		if (out[i] !== "" || i < loop.head) result.push(out[i]);
		const spare = spares.get(i);
		// The line's register as it now reads: a store of a forwarded value
		// was renamed above.
		if (spare)
			result.push(
				`${spare[0] === "d" ? "fmov" : "mov"} ${spare}, ${code(out[i]).split(/[ ,]/)[1]}`,
			);
	}
	return result;
}

/** `ldr xA, M` + `fmov dB, xA` with xA dead after → `ldr dB, M`. */
function load_floats_directly(chunk: string[]): string[] {
	const t = chunk.map(code);
	const pairs: number[] = [];
	for (let i = 0; i + 1 < t.length; i++) {
		const load = /^ldr (x\d+), \[.*\]$/.exec(t[i]);
		if (load && new RegExp(`^fmov d\\d+, ${load[1]}$`).test(t[i + 1])) pairs.push(i);
	}
	if (pairs.length === 0) return chunk;
	const a = analyze_cfg(chunk.join("\n"));
	if (!a) return chunk;
	const after = live_after_lines(a);
	const out = chunk.slice();
	for (const i of pairs) {
		const x = /^ldr (x\d+)/.exec(t[i])![1];
		const live = after[i + 1];
		if (!live || xw_live(live, x)) continue;
		out[i] = t[i].replace(x, /^fmov (d\d+)/.exec(t[i + 1])![1]);
		out[i + 1] = "";
	}
	return out.filter((l, i) => l !== "" || t[i] === "");
}

/** element_forward over lines: returns `input` itself when nothing changed. */
export function element_forward_lines(input: string[]): string[] {
	if (!element_forward_on) return input;
	const out: string[] = [];
	let changed = false;
	for (const [start, end] of function_chunk_bounds(input)) {
		let chunk = input.slice(start, end);
		if (call_free_loops(chunk.map(code)).length) {
			const direct = load_floats_directly(chunk);
			if (direct !== chunk) {
				chunk = direct;
				changed = true;
			}
			const facts = read_param_fields(chunk);
			const tried = new Set<string>();
			for (;;) {
				const t = chunk.map(code);
				const next = call_free_loops(t)
					.reverse()
					.find((l) => !tried.has(t[l.head]));
				if (!next) break;
				tried.add(t[next.head]);
				const moved = rewrite_loop(chunk, next, facts);
				if (moved) {
					chunk = moved;
					changed = true;
				}
			}
		}
		for (const l of chunk) out.push(l);
	}
	return changed ? out : input;
}
