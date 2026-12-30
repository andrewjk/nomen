import {
	type Analysis,
	analyze_cfg,
	function_chunk_bounds,
	live_after_lines,
} from "./asm_cycle_dead_moves.ts";
import { exact_defs, live_before, xw_live } from "./asm_liveness.ts";
import { CANDIDATES, code } from "./asm_loop_carry.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";
import { type ParamFields, read_param_fields } from "./param_fields.ts";

/**
 * Loop-invariant loads: struct fields read through a parameter, and float
 * literals.
 *
 * A loop over lists reads each list's length and data pointer from its
 * header every iteration, because the emitter can't tell that storing an
 * element leaves the header alone:
 *
 *   L.top:                              ldr x4, [x15, #16]
 *     ldr x2, [x15, #16]                ldr x5, [x15, #32]
 *     cmp x12, x2                     L.top:
 *     b.ge L.end                        cmp x12, x4
 *     ldr x0, [x15, #32]          →     b.ge L.end
 *     ldr d0, [x0, x12, lsl #3]         ldr d0, [x5, x12, lsl #3]
 *     fadd d0, d0, d1                   fadd d0, d0, d1
 *     str d0, [x0, x12, lsl #3]         str d0, [x5, x12, lsl #3]
 *     …                                 …
 *
 * The load moves before the loop and the body's load becomes a `mov` from
 * the register (the copy passes after this one fold it). A float literal's
 * `adr xN, _float_op_K` + `ldr dM, [xN]` moves the same way.
 *
 * Loop: a label only jumped to from below, up to its last back-edge, with
 * every label inside reached only from inside, no call, and a line above
 * that falls into it. Outermost loops first.
 *
 * Soundness of moving `ldr xD, [xB, #k]`:
 * - xB holds parameter xA from the entry on: its last write is a
 *   `mov xB, xA` (or `add xB, xA, #n`, whose offsets are n less) above every
 *   label and call (epilogue reloads aside), and
 *   `// param_fields` (param_fields.ts) says offset k of what xA points at
 *   is a plain 8-byte field. The parameter is never null, so reading it
 *   early can't fault. Writes and calls below the loop don't count when
 *   nothing there jumps back above it.
 * - Nothing in the loop writes the field. Stores narrower than 8 bytes
 *   never write an 8-byte field. Stores to the function's own frame can't:
 *   the parameter points outside it. Other 8-byte stores must be indexed by
 *   8 (`[xB, xI, lsl #3]`, or the same address computed just above): they
 *   write a list or array element of at most 8 bytes, and a struct that has
 *   a field is at least 16 bytes (the header word), so no element that small
 *   contains one. An array's length is not one of its elements either. A
 *   pointer asm_pointer_walk.ts walks over the elements counts as indexed. Any other store (pairs, `[xN, #imm]`, vectors, atomics)
 *   leaves the loop alone.
 * - The register is caller-saved, not named in the loop and not live into
 *   it, so nothing else reads or writes it there.
 *
 * Literals live in read-only data, so no store matters; their register is
 * one the function never names.
 *
 * Kill-switch: `set_field_licm_enabled(false)`.
 */

let field_licm_on = true;

export function field_licm_enabled(): boolean {
	return field_licm_on;
}

export function set_field_licm_enabled(enabled: boolean): void {
	field_licm_on = enabled;
}

const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
const JUMP_RE = /^(?:b|b\.\w+|cbn?z|tbn?z)\b.*?([A-Za-z_.$][\w.$]*)$/;
const CALL_RE = /^(?:bl|blr|svc|br)\b/;
const ENDS_RE = /^(?:b|br|ret|brk)(?: |$)/;
const FIELD_LOAD_RE = /^ldu?r (x\d+), \[(x\d+)(?:, #(-?\d+))?\]$/;
const LITERAL_ADR_RE = /^adr (x\d+), (_float_(?:op|lit|const)_\d+)$/;
const STORE_RE = /^(st\w+|ldaddal|swpal|cas\w*)\b/;
const SMALL_STORE_RE = /^(?:strb|strh|sturb|sturh) |^(?:str|stur) [ws]\w+, /;
const FRAME_STORE_RE = /^(?:str|stur|stp) [^[]*\[(?:sp|x29)[\],]/;
const INDEXED_STORE_RE = /^str [xd]\w+, \[x\d+, x\d+, lsl #3\]$/;
const PLAIN_STORE_RE = /^str [xd]\w+, \[(x\d+)\]$/;
const WALKED_STORE_RE = /^str [xd]\w+, \[(x\d+)\], #8$/;
const FP_NAME_RE = /\b[bhsdqv](\d+)\b/g;
const FP_SPARES = [...Array.from({ length: 16 }, (_, i) => 31 - i), 7, 6, 5, 4, 3, 2];
/** How far above a store its address may be computed. */
const ADDRESS_LINES = 8;

export interface Range {
	head: number;
	back: number;
}

/** The loops of `t` (stripped lines), outermost first. A call is let through
 *  when `allow` says so. */
export function call_free_loops(t: string[], allow?: (line: string) => boolean): Range[] {
	const at = new Map<string, number>();
	const refs = new Map<string, number[]>();
	const jumps: number[] = [];
	for (let i = 0; i < t.length; i++) {
		const l = LABEL_RE.exec(t[i]);
		if (l) {
			at.set(l[1], at.has(l[1]) ? -1 : i);
			continue;
		}
		const j = JUMP_RE.exec(t[i]);
		if (j) {
			jumps.push(i);
			const list = refs.get(j[1]);
			if (list) list.push(i);
			else refs.set(j[1], [i]);
		}
	}
	const out: Range[] = [];
	for (const [label, head] of at) {
		const from = refs.get(label);
		if (head < 0 || !from || from[0] < head) continue;
		const back = from[from.length - 1];
		let above = head - 1;
		while (above >= 0 && t[above] === "") above--;
		if (above < 0 || ENDS_RE.test(t[above])) continue;
		let ok = true;
		for (let i = head + 1; i <= back && ok; i++) {
			if (t[i] === "") continue;
			const l = LABEL_RE.exec(t[i]);
			if (l) ok = at.get(l[1]) === i && !(refs.get(l[1]) ?? []).some((r) => r < head || r > back);
			// Numeric labels, directives, calls.
			else ok = !/^[\d.]/.test(t[i]) && (!CALL_RE.test(t[i]) || !!allow?.(t[i]));
		}
		if (ok) out.push({ head, back });
	}
	return out.sort((a, b) => a.head - b.head || b.back - a.back);
}

/** `f`'s fields, as offsets from `by` bytes into it. */
function moved_by(f: ParamFields, by: number): ParamFields {
	const shift = (s: Set<number>): Set<number> => new Set([...s].map((o) => o - by));
	return { words: shift(f.words), owned: shift(f.owned) };
}

/** Registers that hold a parameter for the whole function → its fields. */
export function field_bases(
	t: string[],
	facts: Map<string, ParamFields>,
): Map<string, ParamFields> {
	const out = new Map<string, ParamFields>();
	// Copies made at the entry: above every other label, jump and call.
	let first_label = true;
	const written = new Set<string>();
	const at_entry = new Map<string, number>();
	for (const line of t) {
		if (line === "" || line.startsWith(".") || / = /.test(line)) {
			if (!LABEL_RE.test(line)) continue;
		}
		if (LABEL_RE.test(line)) {
			if (!first_label) break;
			first_label = false;
			continue;
		}
		if (JUMP_RE.test(line) || CALL_RE.test(line) || ENDS_RE.test(line)) break;
		// `add xB, xA, #k` holds it too, k bytes on (an array's elements).
		const mov = /^(?:mov|add) (x\d+), (x\d+)(?:, #(\d+))?$/.exec(line);
		const from = mov && !written.has(mov[2]) ? (facts.get(mov[2]) ?? out.get(mov[2])) : undefined;
		const fields = from && mov![3] ? moved_by(from, Number(mov![3])) : from;
		const instr = parse_asm_instruction_shared(line, 0);
		if (!instr) break;
		for (const d of exact_defs(instr)) {
			const x = d.replace(/^w/, "x");
			at_entry.set(x, (at_entry.get(x) ?? 0) + 1);
			written.add(x);
			out.delete(x);
		}
		if (mov && fields) {
			out.set(mov[1], fields);
			written.delete(mov[1]);
		}
	}
	const calls = t.some((l) => CALL_RE.test(l));
	for (const [reg, fields] of facts) if (!out.has(reg) && !written.has(reg)) out.set(reg, fields);
	// No write after the entry (none at all for a parameter register).
	const writes = new Map<string, number>();
	for (const line of t) {
		if (line === "" || line.startsWith(".") || LABEL_RE.test(line) || / = /.test(line)) continue;
		const instr = parse_asm_instruction_shared(line, 0);
		if (!instr) return new Map();
		const pop = /^ld[rp] [^[]*\[sp/.test(line);
		for (const d of exact_defs(instr)) {
			const x = d.replace(/^w/, "x");
			// A callee-saved register's reload puts back the caller's value; any
			// use of the register in between shows as a second write.
			if (pop && Number(x.slice(1)) >= 19) continue;
			writes.set(x, (writes.get(x) ?? 0) + 1);
		}
	}
	for (const reg of Array.from(out.keys())) {
		const is_param = facts.get(reg) === out.get(reg) && !writes.has(reg);
		const caller_saved = Number(reg.slice(1)) < 19;
		if (!(is_param || writes.get(reg) === at_entry.get(reg)) || (caller_saved && calls))
			out.delete(reg);
	}
	return out;
}

/** Whether a store to `[xA]` writes an 8-byte element: xA was computed as
 *  `base + (index << 3)` on the straight line above. */
function is_element_address(t: string[], store: number, address: string): boolean {
	let shifted: string[] | null = null;
	for (let i = store - 1, n = 0; i >= 0 && n < ADDRESS_LINES; i--) {
		const line = t[i];
		if (line === "") continue;
		n++;
		if (LABEL_RE.test(line) || ENDS_RE.test(line) || JUMP_RE.test(line)) return false;
		const instr = parse_asm_instruction_shared(line, 0);
		if (!instr) return false;
		const defs = exact_defs(instr).map((d) => d.replace(/^w/, "x"));
		if (shifted) {
			const lsl = /^lsl (x\d+), x\d+, #3$/.exec(line);
			if (lsl && shifted.includes(lsl[1])) return true;
			shifted = shifted.filter((r) => !defs.includes(r));
			if (shifted.length === 0) return false;
		} else if (defs.includes(address)) {
			if (new RegExp(`^add ${address}, x\\d+, x\\d+, lsl #3$`).test(line)) return true;
			const add = new RegExp(`^add ${address}, (x\\d+), (x\\d+)$`).exec(line);
			if (!add) return false;
			shifted = [add[1], add[2]];
		}
	}
	return false;
}

/** Whether `reg` is set above the loop to an 8-byte element's address, as
 *  asm_pointer_walk.ts does. */
function starts_at_element(t: string[], head: number, reg: string): boolean {
	const start = new RegExp(`^add ${reg}, x\\d+, x\\d+, lsl #3$`);
	const names = new RegExp(`\\b[xw]${reg.slice(1)}\\b`);
	for (let i = head - 1; i >= 0; i--) if (names.test(t[i])) return start.test(t[i]);
	return false;
}

/** Whether no store in the loop can write a struct field the function was
 *  passed (see the soundness notes above). */
export function stores_spare_fields(t: string[], loop: Range): boolean {
	for (let i = loop.head + 1; i < loop.back; i++) {
		const line = t[i];
		if (!STORE_RE.test(line)) continue;
		if (SMALL_STORE_RE.test(line) || FRAME_STORE_RE.test(line) || INDEXED_STORE_RE.test(line)) {
			continue;
		}
		const walked = WALKED_STORE_RE.exec(line);
		if (walked && starts_at_element(t, loop.head, walked[1])) continue;
		const plain = PLAIN_STORE_RE.exec(line);
		if (!plain || !is_element_address(t, i, plain[1])) return false;
	}
	return true;
}

/** Caller-saved registers the loop never names and that hold nothing at its
 *  entry: free for a value computed before it and read inside. */
export function spare_registers(a: Analysis, t: string[], loop: Range): string[] {
	if (a.line_block[loop.head] < 0) return [];
	const entry = live_before(a, a.live_in, loop.head);
	const named = new Set<string>();
	for (let i = loop.head; i <= loop.back; i++) {
		for (const m of t[i].matchAll(/\b[xw](\d+)\b/g)) named.add(`x${m[1]}`);
	}
	return CANDIDATES.filter((r) => !named.has(r) && !xw_live(entry, r));
}

/** Caller-saved FP registers the function never names. */
export function unnamed_fp(t: string[]): number[] {
	const named = new Set<number>();
	for (const l of t) for (const m of l.matchAll(FP_NAME_RE)) named.add(Number(m[1]));
	return FP_SPARES.filter((n) => !named.has(n));
}

/** The lines that can run before `loop` ends: those down to its last one,
 *  unless something below jumps back above it. */
function up_to(t: string[], loop: Range): string[] {
	const above = new Set<string>();
	for (let i = 0; i <= loop.head; i++) {
		const l = LABEL_RE.exec(t[i]);
		if (l) above.add(l[1]);
	}
	for (let i = loop.back + 1; i < t.length; i++) {
		const j = JUMP_RE.exec(t[i]);
		if (j && above.has(j[1])) return t;
	}
	return t.slice(0, loop.back + 1);
}

/** One loop's rewrite, or null when nothing moves. */
function hoist(lines: string[], loop: Range, facts: Map<string, ParamFields>): string[] | null {
	const t = lines.map(code);
	const fields = new Map<string, { reg: string; off: number; at: number[] }>();
	const literals = new Map<string, number[]>();
	const bases: Map<string, ParamFields> =
		facts.size && stores_spare_fields(t, loop) ? field_bases(up_to(t, loop), facts) : new Map();
	for (let i = loop.head + 1; i < loop.back; i++) {
		const f = FIELD_LOAD_RE.exec(t[i]);
		if (f && bases.get(f[2])?.words.has(Number(f[3] ?? 0))) {
			const key = `${f[2]},${f[3] ?? "0"}`;
			const hit = fields.get(key);
			if (hit) hit.at.push(i);
			else fields.set(key, { reg: f[2], off: Number(f[3] ?? 0), at: [i] });
		}
		const adr = LITERAL_ADR_RE.exec(t[i]);
		if (adr && new RegExp(`^ldr d\\d+, \\[${adr[1]}\\]$`).test(t[i + 1])) {
			literals.set(adr[2], [...(literals.get(adr[2]) ?? []), i]);
		}
	}
	if (fields.size === 0 && literals.size === 0) return null;
	const a = analyze_cfg(lines.join("\n"));
	if (!a) return null;
	const spare = spare_registers(a, t, loop);
	const fp_spare = unnamed_fp(t);

	const out = lines.slice();
	const before: string[] = [];
	for (const f of [...fields.values()].sort((x, y) => y.at.length - x.at.length)) {
		const reg = spare.shift();
		if (!reg) break;
		before.push(`${f.off < 0 ? "ldur" : "ldr"} ${reg}, [${f.reg}, #${f.off}]`);
		for (const i of f.at) out[i] = `mov ${FIELD_LOAD_RE.exec(t[i])![1]}, ${reg}`;
	}
	const after = literals.size ? live_after_lines(a) : [];
	for (const [label, at] of literals) {
		// The address needs a register before the loop: any spare will do.
		const address = spare[0];
		const n = address ? fp_spare.shift() : undefined;
		if (n === undefined) break;
		before.push(`adr ${address}, ${label}`, `ldr d${n}, [${address}]`);
		for (const i of at) {
			const base = LITERAL_ADR_RE.exec(t[i])![1];
			const live = after[i + 1];
			if (live && !xw_live(live, base)) out[i] = "";
			const d = /^ldr d(\d+)/.exec(t[i + 1])![1];
			out[i + 1] = replace_reads(out, i + 2, d, n) ? "" : `fmov d${d}, d${n}`;
		}
	}
	if (before.length === 0) return null;
	out.splice(loop.head, 0, ...before);
	return out.filter((l, i) => l !== "" || i < loop.head);
}

const FP_OP_RE = /^(fadd|fsub|fmul|fdiv|fnmul|fmadd|fmsub|fnmadd|fnmsub|fmax|fmin) (d\d+), (.*)$/;

/** Read d<to> for d<from> from `start` on, up to the arithmetic that
 *  overwrites d<from>; false (nothing changed) when there is none. */
export function replace_reads(lines: string[], start: number, from: string, to: number): boolean {
	const edits: [number, string][] = [];
	const name = new RegExp(`\\b[bhsdqv]${from}\\b`);
	for (let i = start; i < lines.length; i++) {
		const line = code(lines[i]);
		if (line === "") continue;
		if (LABEL_RE.test(line) || JUMP_RE.test(line) || ENDS_RE.test(line) || CALL_RE.test(line)) {
			return false;
		}
		if (!name.test(line)) continue;
		const op = FP_OP_RE.exec(line);
		if (!op) return false;
		edits.push([
			i,
			`${op[1]} ${op[2]}, ${op[3].replace(new RegExp(`\\bd${from}\\b`, "g"), `d${to}`)}`,
		]);
		if (op[2] === `d${from}`) {
			for (const [k, text] of edits) lines[k] = text;
			return true;
		}
	}
	return false;
}

/** Drop the register moves nothing reads from the loops headed by `labels`:
 *  the staging moves of the compares and loads that changed. */
function drop_dead_moves(chunk: string[], labels: string[]): string[] {
	for (;;) {
		const a = analyze_cfg(chunk.join("\n"));
		if (!a) return chunk;
		const after = live_after_lines(a);
		const dead = new Set<number>();
		for (const l of call_free_loops(chunk.map(code))) {
			if (!labels.includes(code(chunk[l.head]))) continue;
			for (let i = l.head + 1; i < l.back; i++) {
				const mov = /^mov (x\d+), (?:x\d+|#-?\d+)$/.exec(code(chunk[i]));
				const live = after[i];
				if (mov && live && !xw_live(live, mov[1])) dead.add(i);
			}
		}
		if (dead.size === 0) return chunk;
		chunk = chunk.filter((_, i) => !dead.has(i));
	}
}

/** field_licm over lines: returns `input` itself when nothing changed. */
export function field_licm_lines(input: string[]): string[] {
	if (!field_licm_on) return input;
	const out: string[] = [];
	let changed = false;
	for (const [start, end] of function_chunk_bounds(input)) {
		let chunk = input.slice(start, end);
		const facts = read_param_fields(chunk);
		if (chunk.some((l) => JUMP_RE.test(code(l)))) {
			// Each round moves what one loop allows; the next sees its result.
			const tried = new Set<string>();
			const moved_loops: string[] = [];
			for (;;) {
				const loops = call_free_loops(chunk.map(code));
				const next = loops.find((l) => !tried.has(code(chunk[l.head])));
				if (!next) break;
				const label = code(chunk[next.head]);
				tried.add(label);
				const moved = hoist(chunk, next, facts);
				if (moved) {
					chunk = moved;
					changed = true;
					moved_loops.push(label);
				}
			}
			if (moved_loops.length) chunk = drop_dead_moves(chunk, moved_loops);
		}
		for (const l of chunk) out.push(l);
	}
	return changed ? out : input;
}
