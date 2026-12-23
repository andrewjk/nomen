import { join_lines, split_lines } from "../build_common/asm_lines.ts";
import { closed_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import { type FpModel, fp_model } from "./asm_fp_dce.ts";
import { code } from "./asm_fp_values.ts";
import { collect_double_labels } from "./asm_remat.ts";
import { chunk_memo, new_chunk_memo } from "./memo.ts";

/**
 * One register per float constant.
 *
 * Every use of a literal loads it into a register of its own, and the passes
 * that move those loads out of loops (asm_remat.ts, asm_load_cse.ts) move each
 * one separately. An unrolled loop that multiplies by `0.01` six times holds
 * six copies of it, and the values it works on go without:
 *
 *     fmov d18, #0.5                      fmov d18, #0.5
 *     fmov d19, #0.5                      fmov d19, #0.5        (now unread)
 *     loop:                          →    loop:
 *     fadd d1, d1, d18                    fadd d1, d1, d18
 *     fadd d2, d2, d19                    fadd d2, d2, d18
 *
 * This follows which registers hold which constant along every path, and makes
 * each read of one use a single register among those that hold it there: the one
 * written least often in the function, so usually one loaded ahead of the loop.
 * asm_fp_dce.ts then drops the copies nothing reads.
 *
 * Knowing the constants also turns a product by two into a sum, which is ready
 * a cycle sooner and leaves the 2.0 unread:
 *
 *     fmul d17, d19, d8              →    fadd d17, d8, d8
 *
 * Soundness:
 * - A register counts as holding a constant only where every path there last
 *   wrote that constant's bits to it, so reading another that also counts gives
 *   the same operand. 0.0 and -0.0 are different constants.
 * - A constant is an `fmov` immediate, `xzr`, or the load of a word of the
 *   compiler's own literal pool, right after the address is formed.
 * - A call leaves d8–d15 alone and nothing else. A line the parser doesn't
 *   know, and one whose registers it may change in a way not listed here,
 *   forget what they might touch.
 * - `2.0 * x` and `x + x` are the same bits for every x: both are the exact
 *   double, rounded once, and both hand on a NaN's payload.
 * - Only reads of a whole d-register or of lane 0 are renamed.
 * - A function piece that other code jumps into the middle of is left alone.
 *
 * Kill-switch: `set_shared_constants_enabled(false)`.
 */

let shared_constants_on = true;

export function shared_constants_enabled(): boolean {
	return shared_constants_on;
}

export function set_shared_constants_enabled(enabled: boolean): void {
	shared_constants_on = enabled;
}

/** Instructions that write their first operand, and only read the others. */
const FIRST_IS_RESULT = new Set(
	(
		"fadd fsub fmul fdiv fsqrt fneg fabs fmadd fmsub fnmadd fnmsub fnmul fmax fmin fmaxnm " +
		"fminnm fabd fcsel fmov fcvt fcvtzs fcvtzu scvtf ucvtf dup faddp"
	).split(" "),
);
/** Those that write no FP register. */
const ONLY_READS = new Set("fcmp fcmpe str stur stp".split(" "));
const FP_TOKEN_RE = /\b[vqdshb](\d+)\b/g;
const READ_RE = /\b(?:d(\d+)\b|v(\d+)(\.d\[0\]))/g;

/** What each register holds: a constant's name, or null. */
type State = (string | null)[];

function name_of(value: number): string {
	return Object.is(value, -0) ? "-0" : String(value);
}

/** The constant a line loads, as [register, name]. */
function constant_at(m: FpModel, i: number, doubles: Map<string, number>): [number, string] | null {
	const t = code(m.lines[i]);
	const immediate = /^fmov d(\d+), (?:#(-?[\d.]+(?:e[-+]?\d+)?)|xzr)$/.exec(t);
	if (immediate) return [Number(immediate[1]), name_of(Number(immediate[2] ?? 0))];
	const load = /^ldr d(\d+), \[(x\d+)\]$/.exec(t);
	if (!load) return null;
	const before = (k: number): [string, number] => {
		do k--;
		while (k >= 0 && m.kind[k] === "skip");
		return [k >= 0 && m.kind[k] === "instr" ? code(m.lines[k]) : "", k];
	};
	const [last, at] = before(i);
	let label = "";
	if (last.startsWith(`adr ${load[2]}, `)) label = last.slice(last.indexOf(",") + 2);
	else {
		const low = /^add (x\d+), \1, ([\w.$]+)@PAGEOFF$/.exec(last);
		if (low?.[1] !== load[2]) return null;
		if (before(at)[0] === `adrp ${load[2]}, ${low[2]}@PAGE`) label = low[2];
	}
	const value = doubles.get(label);
	return value === undefined || Number.isNaN(value) ? null : [Number(load[1]), name_of(value)];
}

/** Moves `state` past line i. */
function step(m: FpModel, i: number, state: State, constant: [number, string] | null): void {
	if (m.kind[i] !== "instr") return;
	const p = m.parsed[i];
	const t = code(m.lines[i]);
	if (constant) state[constant[0]] = constant[1];
	else if (!p) state.fill(null);
	else if (p.op === "bl" || p.op === "blr" || p.op === "svc") {
		for (let r = 0; r < 32; r++) if (r < 8 || r > 15) state[r] = null;
	} else if (!ONLY_READS.has(p.op)) {
		const copy = /^fmov d(\d+), d(\d+)$/.exec(t);
		if (copy) {
			state[Number(copy[1])] = state[Number(copy[2])];
			return;
		}
		const written = FIRST_IS_RESULT.has(p.op) ? t.split(",")[0] : t;
		for (const r of written.matchAll(FP_TOKEN_RE)) state[Number(r[1])] = null;
	}
}

function rewrite_chunk(chunk: string, doubles: Map<string, number>): string | null {
	const m = fp_model(chunk);
	if (!m || m.blocks.length === 0) return null;
	const constants = m.lines.map((_, i) =>
		m.kind[i] === "instr" ? constant_at(m, i, doubles) : null,
	);
	const names = constants.filter((c) => c !== null).map((c) => c[1]);
	if (new Set(names).size === names.length && !names.includes("2")) return null;

	// What every path to a block's start agrees on.
	const at_start: (State | null)[] = m.blocks.map(() => null);
	at_start[0] = Array.from({ length: 32 }, () => null);
	const work = [0];
	for (let b = work.pop(); b !== undefined; b = work.pop()) {
		const state = at_start[b]!.slice();
		for (let i = m.blocks[b].start; i <= m.blocks[b].end; i++) step(m, i, state, constants[i]);
		for (const next of m.blocks[b].succ) {
			const known = at_start[next];
			const met = known ? known.map((v, r) => (v === state[r] ? v : null)) : state.slice();
			if (known && met.every((v, r) => v === known[r])) continue;
			at_start[next] = met;
			work.push(next);
		}
	}

	// Registers written least, then first, come first.
	const writes = Array.from({ length: 32 }, () => 0);
	const first = Array.from({ length: 32 }, () => Infinity);
	m.lines.forEach((line, i) => {
		const p = m.parsed[i];
		if (m.kind[i] !== "instr" || !p || ONLY_READS.has(p.op)) return;
		for (const r of code(line).split(",")[0].matchAll(FP_TOKEN_RE)) {
			writes[Number(r[1])]++;
			first[Number(r[1])] = Math.min(first[Number(r[1])], i);
		}
	});
	const order = Array.from({ length: 32 }, (_, r) => r).sort(
		(a, b) => writes[a] - writes[b] || (first[a] < first[b] ? -1 : 1),
	);

	/** A product by a register holding 2.0, as a sum; else the line itself. */
	const doubled = (line: string, state: State): string => {
		const t = code(line);
		const scalar = /^fmul (d\d+), d(\d+), d(\d+)$/.exec(t);
		if (scalar) {
			const [, to, a, b] = scalar;
			const x = state[Number(b)] === "2" ? a : state[Number(a)] === "2" ? b : null;
			return x === null ? line : `fadd ${to}, d${x}, d${x}`;
		}
		const lanes = /^fmul (v\d+\.2d), (v\d+\.2d), v(\d+)\.d\[0\]$/.exec(t);
		if (!lanes || state[Number(lanes[3])] !== "2") return line;
		return `fadd ${lanes[1]}, ${lanes[2]}, ${lanes[2]}`;
	};

	const out = m.lines.slice();
	let changed = false;
	m.blocks.forEach((block, b) => {
		const state = at_start[b]?.slice();
		if (!state) return;
		for (let i = block.start; i <= block.end; i++) {
			const p = m.parsed[i];
			if (m.kind[i] === "instr" && p && (FIRST_IS_RESULT.has(p.op) || ONLY_READS.has(p.op))) {
				const line = doubled(m.lines[i], state);
				const from = ONLY_READS.has(p.op) ? 0 : line.indexOf(",");
				const renamed = line.slice(from).replace(READ_RE, (all, d, v, lane) => {
					const held = state[Number(d ?? v)];
					if (held === null) return all;
					const r = order.find((x) => state[x] === held)!;
					return d === undefined ? `v${r}${lane}` : `d${r}`;
				});
				if (line !== m.lines[i] || renamed !== line.slice(from)) {
					out[i] = line.slice(0, from) + renamed;
					changed = true;
				}
			}
			step(m, i, state, constants[i]);
		}
	});
	return changed ? out.join("\n") : null;
}

const memo = new_chunk_memo();

/** shared_constants over lines: returns `input` itself when nothing changed. */
export function shared_constants_lines(input: string[]): string[] {
	if (!shared_constants_on) return input;
	const doubles = collect_double_labels(input);
	const cache = chunk_memo(memo);
	const out: string[] = [];
	let changed = false;
	for (const [start, end, closed] of closed_chunk_bounds(input)) {
		const lines = input.slice(start, end);
		if (closed && lines.some((l) => /^\s*(?:ldr|fmov) d/.test(l))) {
			const chunk = join_lines(lines);
			// The pool lies outside the function: its values are part of the key.
			const used = [...new Set(chunk.match(/\b_float_\w+/g) ?? [])];
			const key = `${used.map((l) => `${l}=${doubles.get(l)}`).join(" ")}\n${chunk}`;
			let text = cache.get(key);
			if (text === undefined) {
				text = rewrite_chunk(chunk, doubles);
				cache.set(key, text);
			}
			if (text !== null) {
				changed = true;
				for (const l of split_lines(text)) out.push(l);
				continue;
			}
		}
		for (const l of lines) out.push(l);
	}
	return changed ? out : input;
}
