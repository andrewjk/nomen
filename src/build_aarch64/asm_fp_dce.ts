/**
 * Dead FP-value and dead frame-store elimination (PERFORMANCE §7 item 16).
 *
 * The per-statement FP emission leaves three kinds of residue that no
 * other pass prices, because the existing liveness universe
 * (asm_liveness.ts) has no q/v spellings and no frame-slot model:
 *
 * - home-slot syncs of register-pinned floats: the prologue loads
 *   never-written home slots into the pinned registers (`ldr d12,
 *   [x29, #80]`, the value redefined before any read), and the
 *   function's exit block writes them all back (`str d12, [x29, #80]`)
 *   into a frame that dies at `ret`;
 * - SLP lane-1 syncs (`mov d0, v10.d[1]` + `str d0, [x29, #104]`) into
 *   slots nothing ever reads;
 * - the d0 staging protocol: `ldr d0, M` + `fmov dN, d0`, and
 *   `fmov d0, dA` + `fsqrt d0, d0` + `fmov dB, d0`.
 *
 * Per function chunk, a backward liveness fixpoint over the 32 FP
 * registers (d/q/v/s/h/b spellings of one register share a unit) plus the
 * frame's 8-byte granules (`[x29, #k]`) deletes pure FP definitions whose
 * register is dead, FP-source frame stores whose bytes are dead, and folds
 * the staging copies above. Measured on nbody: −8% rolled, −15% unrolled.
 *
 * Soundness model:
 * - CFG from analyze_cfg (asm_cycle_dead_moves.ts); a chunk it cannot model
 *   (`br`, unresolved targets) is left unchanged.
 * - A def is a KILL only for a known pure op with a whole-register
 *   destination (AArch64 SIMD writes zero the unwritten upper bits);
 *   lane-indexed destinations, accumulating ops (`fmla`), and anything
 *   unparsed read every FP register they mention and kill nothing.
 * - `bl`/`blr`/`svc` read d0–d7 and kill nothing; `ret` reads d0–d3 and
 *   d8–d15 (the HFA return registers — at most 4 members under AAPCS64 —
 *   and the callee-saved set; the epilogue's `ldr d8, [sp], #16` restores
 *   kill the callee-saved ones). d4–d7 are dead at `ret`, and so are the
 *   result registers a function's facts say it leaves empty
 *   (param_fields.ts's fp_results).
 * - Frame slots are tracked only when the chunk sets up exactly one frame
 *   (`mov x29, sp`) before any `[x29, …]` access, and the frame address
 *   is otherwise kept in: x29 appears only as an immediate-offset memory
 *   base, in the frame setup/teardown, or as `add xD, x29, #k`; no
 *   non-writeback `[sp, …]` access, no `mov/add xD, sp`. An `add xD, x29,
 *   #k` whose result is redefined unread is inert; any other hands out the
 *   object at k, and every byte from k - 8 up counts as escaped (a callee
 *   reaches the object's fields, and an array's length word just below its
 *   data, never the slots further down). Then nothing
 *   outside this function can read a slot below the lowest escape, and the
 *   frame dies at `ret` (no slot is live at exit). Partial stores (`strb`,
 *   an unaligned range) kill nothing; a load reads every granule it
 *   overlaps.
 * - Dead frame stores go whatever their source (FP or GPR: per-statement
 *   lowering spills every argument and inlined-call operand to a fresh
 *   slot, most never read back), but only below the lowest escape.
 *
 * Kill-switch: `NOMEN_FP_DCE=0` (or `set_fp_dce_enabled(false)`) returns
 * the text unchanged.
 */

import { join_lines, split_lines } from "../build_common/asm_lines.ts";
import { analyze_cfg, function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import type { AsmInstruction, Operand } from "./asm_ir.ts";
import { exact_defs, reads_of } from "./asm_liveness.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";
import { chunk_memo, new_chunk_memo } from "./memo.ts";
import { fp_results } from "./param_fields.ts";

let fp_dce_on = process.env.NOMEN_FP_DCE !== "0";
let mem_forward_on = process.env.NOMEN_MEMFWD !== "0";

export function set_mem_forward_enabled(enabled: boolean): void {
	mem_forward_on = enabled;
}

let fp_slot_promotion_on = true;

/** Kill-switch for F4 (shape tests that pin the allocator's slot traffic). */
export function set_fp_slot_promotion_enabled(enabled: boolean): void {
	fp_slot_promotion_on = enabled;
}

export function fp_dce_enabled(): boolean {
	return fp_dce_on;
}

export function set_fp_dce_enabled(enabled: boolean): void {
	fp_dce_on = enabled;
}

/** Pure ops: a whole-register FP destination fully defined from the
 *  sources, no memory or flag side effect (flag READS, `fcsel`, are fine). */
const PURE_FP_OPS = new Set([
	"fmov",
	"mov",
	"dup",
	"movi",
	"fadd",
	"fsub",
	"fmul",
	"fdiv",
	"fsqrt",
	"fneg",
	"fabs",
	"fmadd",
	"fmsub",
	"fnmadd",
	"fnmsub",
	"fnmul",
	"fmax",
	"fmin",
	"fmaxnm",
	"fminnm",
	"faddp",
	"fabd",
	"scvtf",
	"ucvtf",
	"fcvt",
	"frintm",
	"frintp",
	"frintz",
	"frintn",
	"frinta",
	"frintx",
	"frinti",
	"fcsel",
	"ext",
	"zip1",
	"zip2",
	"uzp1",
	"uzp2",
	"trn1",
	"trn2",
]);

/** Scalar ops whose destination may be renamed (the staging folds). */
const FOLDABLE_DEF_OPS = new Set([
	"ldr",
	"ldur",
	"fadd",
	"fsub",
	"fmul",
	"fdiv",
	"fsqrt",
	"fneg",
	"fabs",
	"fmadd",
	"fmsub",
	"fnmul",
	"fmax",
	"fmin",
	"fmaxnm",
	"fminnm",
	"fabd",
	"scvtf",
	"ucvtf",
	"frintm",
	"frintp",
	"frintz",
	"frintn",
	"frinta",
	"frintx",
	"frinti",
	"fcsel",
	"faddp",
	"mov",
	"fmov",
]);

const LOAD_OPS = new Set([
	"ldr",
	"ldur",
	"ldrb",
	"ldrh",
	"ldrsb",
	"ldrsh",
	"ldrsw",
	"ldurb",
	"ldurh",
	"ldursb",
	"ldursh",
	"ldursw",
	"ldp",
	"ldnp",
]);

const STORE_OPS = new Set(["str", "stur", "strb", "strh", "sturb", "sturh", "stp", "stnp"]);

const FP_NAME_RE = /^[vqdshb](\d+)(?:$|\.)/;
const FP_TOKEN_RE = /\b[vqdshb](\d+)\b/g;
const SCALAR_D_RE = /^d(\d+)$/;

/** FP register number of an operand spelling, -1 for anything else. */
function fp_unit(name: string): number {
	const m = FP_NAME_RE.exec(name);
	if (!m) return -1;
	const n = Number(m[1]);
	return n <= 31 ? n : -1;
}

function is_lane(name: string): boolean {
	return name.includes("[");
}

function access_size(op: string, reg: Operand | undefined): number {
	if (op.endsWith("b") && !op.endsWith("sb")) return 1;
	if (op.endsWith("h") && !op.endsWith("sh")) return 2;
	if (op.endsWith("sb")) return 1;
	if (op.endsWith("sh")) return 2;
	if (op.endsWith("sw")) return 4;
	if (!reg || reg.kind !== "reg") return 8;
	const c = reg.name[0];
	if (c === "q" || reg.width === 128) return 16;
	if (c === "w" || c === "s") return 4;
	if (c === "h") return 2;
	if (c === "b") return 1;
	return 8;
}

interface Effect {
	/** FP units read. */
	use_fp: number[];
	/** FP units fully defined. */
	kill_fp: number[];
	/** Frame byte range read: [offset, size]. */
	use_slot: [number, number] | null;
	/** Frame byte range written (kills only whole granules). */
	kill_slot: [number, number] | null;
	/** "fp": deletable when every kill_fp unit is dead; "store": when every
	 *  granule of kill_slot is dead; null: never. */
	deletable: "fp" | "store" | null;
	/** Reads/writes every FP register / ends the function. */
	ret?: boolean;
}

const ARG_FP = [0, 1, 2, 3, 4, 5, 6, 7];
const RET_FP = [0, 1, 2, 3, 8, 9, 10, 11, 12, 13, 14, 15];

function text_fp_units(text: string): number[] {
	const out: number[] = [];
	for (const m of text.matchAll(FP_TOKEN_RE)) {
		const n = Number(m[1]);
		if (n <= 31) out.push(n);
	}
	return out;
}

function frame_imm(o: Operand): number | null {
	if (o.kind !== "mem" || o.base !== "x29" || o.writeback !== undefined) return null;
	if (o.offset === undefined) return 0;
	if (o.offset.kind !== "imm") return null;
	return Number(o.offset.value);
}

/** The instruction's effect on FP units and frame slots. */
function effect_of(instr: AsmInstruction | null, text: string): Effect {
	const none: Effect = {
		use_fp: [],
		kill_fp: [],
		use_slot: null,
		kill_slot: null,
		deletable: null,
	};
	if (!instr) return { ...none, use_fp: text_fp_units(text) };
	const op = instr.op;
	const ops = instr.operands;
	if (op === "bl" || op === "blr" || op === "svc") return { ...none, use_fp: ARG_FP };
	if (op === "ret") return { ...none, use_fp: RET_FP, ret: true };
	const mem_idx = ops.findIndex((o) => o.kind === "mem");
	if (STORE_OPS.has(op) && mem_idx > 0) {
		const use_fp: number[] = [];
		let all_regs = mem_idx > 0;
		for (let k = 0; k < mem_idx; k++) {
			const o = ops[k];
			if (o.kind !== "reg") {
				all_regs = false;
				continue;
			}
			const u = fp_unit(o.name);
			if (u >= 0) use_fp.push(u);
		}
		const off = frame_imm(ops[mem_idx]);
		if (off === null) return { ...none, use_fp };
		const size = access_size(op, ops[0]) * (op === "stp" || op === "stnp" ? 2 : 1);
		return {
			...none,
			use_fp,
			kill_slot: [off, size],
			deletable: all_regs ? "store" : null,
		};
	}
	if (LOAD_OPS.has(op) && mem_idx > 0) {
		const kill_fp: number[] = [];
		let all_fp = true;
		for (let k = 0; k < mem_idx; k++) {
			const o = ops[k];
			if (o.kind !== "reg") continue;
			const u = fp_unit(o.name);
			if (u >= 0 && !is_lane(o.name)) kill_fp.push(u);
			else all_fp = false;
		}
		const mem = ops[mem_idx];
		const off = frame_imm(mem);
		const size = access_size(op, ops[0]) * (op === "ldp" || op === "ldnp" ? 2 : 1);
		const pure = mem.kind === "mem" && mem.writeback === undefined;
		return {
			...none,
			kill_fp,
			use_slot: off === null ? null : [off, size],
			deletable: pure && all_fp && kill_fp.length > 0 ? "fp" : null,
		};
	}
	const first = ops[0];
	const use_fp: number[] = [];
	for (let k = 1; k < ops.length; k++) {
		const o = ops[k];
		if (o.kind === "reg") {
			const u = fp_unit(o.name);
			if (u >= 0) use_fp.push(u);
		}
	}
	if (first && first.kind === "reg") {
		const d = fp_unit(first.name);
		if (d >= 0) {
			if (PURE_FP_OPS.has(op) && !is_lane(first.name) && mem_idx < 0) {
				return { ...none, use_fp, kill_fp: [d], deletable: "fp" };
			}
			// Accumulating / lane-insert / unknown: reads its destination.
			return { ...none, use_fp: [...use_fp, d] };
		}
		if (op === "fcmp" || op === "fcmpe" || op === "fccmp" || op === "fccmpe") {
			return { ...none, use_fp: text_fp_units(text) };
		}
	}
	return { ...none, use_fp: text_fp_units(text) };
}

/** An array value points at its first element; its length is the word
 *  below (`ldr x0, [x0, #-8]`), so a handed-out address exposes it too. */
const ARRAY_HEADER_BYTES = 8;

/** Same GPR, either view (`x3` / `w3`). */
function gpr_num(name: string): number {
	const g = /^[xw](\d+)$/.exec(name);
	return g ? Number(g[1]) : -1;
}

/** Is `dest`, just defined at line i, redefined before anything reads it
 *  (straight-line, within the block)? */
function add_result_dead(
	lines: string[],
	parsed: (AsmInstruction | null)[],
	i: number,
	dest: string,
): boolean {
	const n = gpr_num(dest);
	if (n < 0) return false;
	for (let j = i + 1; j < lines.length; j++) {
		const t = lines[j].trim();
		if (t === "" || t.startsWith("//")) continue;
		const nx = parsed[j];
		if (!nx) return false;
		if (nx.op === "ret" || nx.op.startsWith("b") || nx.op === "svc") return false;
		if (reads_of(nx).some((r) => gpr_num(r) === n)) return false;
		if (exact_defs(nx).some((d) => gpr_num(d) === n)) return true;
	}
	return false;
}

/**
 * Does the chunk keep its frame private? (see the soundness model) Returns
 * null when not, else the lowest frame offset whose address escapes
 * (Infinity for none): an `add xD, x29, #k` whose result is used hands out
 * the object at k, and everything from k - 8 (an array's length word) up is
 * treated as reachable.
 */
function frame_privacy(lines: string[], parsed: (AsmInstruction | null)[]): number | null {
	let escape_from = Infinity;
	let frame_setups = 0;
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i].trim();
		if (!/\b(x29|sp|fp)\b/.test(t)) continue;
		const instr = parsed[i];
		if (!instr) {
			// Labels/directives never name registers; an unparsed
			// instruction that does is beyond the model.
			if (/^([A-Za-z_.$][\w.$]*|\d+):$/.test(t) || t.startsWith(".") || t.startsWith("//"))
				continue;
			return null;
		}
		const ops = instr.operands;
		if (t === "mov x29, sp") {
			frame_setups++;
			continue;
		}
		// Frame record push/pop: `stp x29, x30, [sp, #-16]!` / `ldp …, [sp], #16`.
		if (
			(instr.op === "stp" || instr.op === "ldp") &&
			ops.length === 3 &&
			ops[0].kind === "reg" &&
			ops[0].name === "x29" &&
			ops[2].kind === "mem" &&
			ops[2].base === "sp" &&
			ops[2].writeback !== undefined
		) {
			continue;
		}
		let ok = true;
		for (let k = 0; k < ops.length; k++) {
			const o = ops[k];
			if (o.kind === "mem") {
				if (o.base === "sp" && o.writeback === undefined) ok = false;
				if (o.base === "x29") {
					if (frame_setups === 0) ok = false;
					if (o.writeback !== undefined) ok = false;
					if (o.offset !== undefined && o.offset.kind !== "imm") ok = false;
				}
				if (o.base === "fp") ok = false;
				if (o.offset?.kind === "reg" && (o.offset.name === "x29" || o.offset.name === "sp"))
					ok = false;
				continue;
			}
			if (o.kind !== "reg") continue;
			if (o.name === "sp") {
				// `sub/add sp, sp, #k` frame sizing is fine; sp copied
				// anywhere else is a frame address.
				if (
					(instr.op === "sub" || instr.op === "add") &&
					ops[0].kind === "reg" &&
					ops[0].name === "sp"
				)
					continue;
				ok = false;
			}
			if (o.name === "x29" || o.name === "fp") {
				// `add xD, x29, #k`: inert when the result is redefined
				// unread; otherwise the frame from k up escapes.
				if (
					instr.op === "add" &&
					k === 1 &&
					ops.length === 3 &&
					ops[0].kind === "reg" &&
					ops[2].kind === "imm"
				) {
					if (!add_result_dead(lines, parsed, i, ops[0].name)) {
						// An array's length word sits just below its data.
						escape_from = Math.min(escape_from, Number(ops[2].value) - ARRAY_HEADER_BYTES);
					}
					continue;
				}
				ok = false;
			}
		}
		if (!ok) return null;
	}
	return frame_setups === 1 ? escape_from : null;
}

/** Bit-set over FP units (0–31) + frame granules (32+). */
class Live {
	words: Uint32Array;
	constructor(n: number) {
		this.words = new Uint32Array((n + 31) >>> 5);
	}
	has(b: number): boolean {
		return ((this.words[b >>> 5] >>> (b & 31)) & 1) !== 0;
	}
	add(b: number): void {
		this.words[b >>> 5] |= 1 << (b & 31);
	}
	del(b: number): void {
		this.words[b >>> 5] &= ~(1 << (b & 31));
	}
	or(o: Live): void {
		for (let k = 0; k < this.words.length; k++) this.words[k] |= o.words[k];
	}
	copy(): Live {
		const c = new Live(0);
		c.words = this.words.slice();
		return c;
	}
	eq(o: Live): boolean {
		for (let k = 0; k < this.words.length; k++) if (this.words[k] !== o.words[k]) return false;
		return true;
	}
	fill(): void {
		this.words.fill(0xffffffff);
	}
}

interface ChunkModel {
	lines: string[];
	parsed: (AsmInstruction | null)[];
	kind: ("label" | "instr" | "skip")[];
	blocks: { start: number; end: number; succ: number[] }[];
	effects: Effect[];
	track_slots: boolean;
	/** Frame offsets from here up have escaped: stores there stay. */
	escape_from: number;
	granule: Map<number, number>;
	nbits: number;
}

function granules_overlapping(r: [number, number]): number[] {
	const out: number[] = [];
	for (let g = Math.floor(r[0] / 8); g * 8 < r[0] + r[1]; g++) out.push(g);
	return out;
}

function granules_covered(r: [number, number]): number[] {
	const out: number[] = [];
	for (let g = Math.ceil(r[0] / 8); g * 8 + 8 <= r[0] + r[1]; g++) out.push(g);
	return out;
}

function build_model(chunk: string): ChunkModel | null {
	const a = analyze_cfg(chunk);
	if (!a) return null;
	const effects = a.lines.map((t, i) =>
		a.kind[i] === "instr" ? effect_of(a.parsed[i], t) : (null as unknown as Effect),
	);
	// A function that returns nothing, or one word, leaves nothing in the
	// other result registers.
	const results = fp_results(a.lines);
	if (results !== null) {
		for (const e of effects) {
			if (e?.ret) e.use_fp = RET_FP.filter((u) => u >= 8 || u < results);
		}
	}
	const privacy = frame_privacy(a.lines, a.parsed);
	const track_slots = privacy !== null;
	const granule = new Map<number, number>();
	let nbits = 32;
	if (track_slots) {
		for (const e of effects) {
			if (!e) continue;
			for (const r of [e.use_slot, e.kill_slot]) {
				if (!r) continue;
				for (const g of granules_overlapping(r)) {
					if (!granule.has(g)) granule.set(g, nbits++);
				}
			}
		}
	}
	return {
		lines: a.lines,
		parsed: a.parsed,
		kind: a.kind,
		blocks: a.blocks,
		effects,
		track_slots,
		escape_from: privacy ?? -Infinity,
		granule,
		nbits,
	};
}

/** Backward step; returns true when the instruction is dead (and then
 *  leaves `live` untouched). */
function step(m: ChunkModel, i: number, live: Live, deleted: boolean[]): boolean {
	if (deleted[i]) return false;
	const e = m.effects[i];
	if (!e) return false;
	const slot_bits = (gs: number[]): number[] =>
		gs.map((g) => m.granule.get(g)).filter((b): b is number => b !== undefined);
	if (e.deletable === "fp" && e.kill_fp.every((u) => !live.has(u))) return true;
	if (
		e.deletable === "store" &&
		m.track_slots &&
		e.kill_slot &&
		e.kill_slot[0] + e.kill_slot[1] <= m.escape_from
	) {
		if (slot_bits(granules_overlapping(e.kill_slot)).every((b) => !live.has(b))) return true;
	}
	for (const u of e.kill_fp) live.del(u);
	if (m.track_slots && e.kill_slot)
		for (const b of slot_bits(granules_covered(e.kill_slot))) live.del(b);
	if (e.ret) {
		// The frame dies with the function.
		for (const b of m.granule.values()) live.del(b);
	}
	for (const u of e.use_fp) live.add(u);
	if (m.track_slots && e.use_slot)
		for (const b of slot_bits(granules_overlapping(e.use_slot))) live.add(b);
	return false;
}

/** Block live-in fixpoint, honoring already-deleted lines. */
function block_live_in(m: ChunkModel, deleted: boolean[]): Live[] {
	const nb = m.blocks.length;
	const live_in: Live[] = Array.from({ length: nb }, () => new Live(m.nbits));
	let changed = true;
	while (changed) {
		changed = false;
		for (let b = nb - 1; b >= 0; b--) {
			const blk = m.blocks[b];
			const live = live_out(m, b, live_in);
			for (let i = blk.end; i >= blk.start; i--) {
				if (m.kind[i] !== "instr") continue;
				step(m, i, live, deleted);
			}
			if (!live.eq(live_in[b])) {
				live_in[b] = live;
				changed = true;
			}
		}
	}
	return live_in;
}

function live_out(m: ChunkModel, b: number, live_in: Live[]): Live {
	const blk = m.blocks[b];
	const live = new Live(m.nbits);
	const end = m.parsed[blk.end];
	if (blk.succ.length === 0 && !(end && (end.op === "ret" || end.op === "b"))) {
		// Falls off the chunk: anything may be read next.
		live.fill();
		return live;
	}
	for (const s of blk.succ) live.or(live_in[s]);
	return live;
}

/** One deletion sweep; returns the number of lines newly deleted. */
function sweep(m: ChunkModel, deleted: boolean[]): number {
	const live_in = block_live_in(m, deleted);
	let n = 0;
	for (let b = 0; b < m.blocks.length; b++) {
		const blk = m.blocks[b];
		const live = live_out(m, b, live_in);
		for (let i = blk.end; i >= blk.start; i--) {
			if (m.kind[i] !== "instr") continue;
			if (step(m, i, live, deleted)) {
				deleted[i] = true;
				n++;
			}
		}
	}
	return n;
}

/** FP units live just after each instruction line. */
function live_after(m: ChunkModel, deleted: boolean[]): (Live | null)[] {
	const live_in = block_live_in(m, deleted);
	const after: (Live | null)[] = m.lines.map(() => null);
	for (let b = 0; b < m.blocks.length; b++) {
		const blk = m.blocks[b];
		const live = live_out(m, b, live_in);
		for (let i = blk.end; i >= blk.start; i--) {
			if (m.kind[i] !== "instr" || deleted[i]) continue;
			after[i] = live.copy();
			step(m, i, live, deleted);
		}
	}
	return after;
}

export type FpModel = Pick<ChunkModel, "lines" | "parsed" | "kind" | "blocks" | "track_slots">;

/** One function's model for asm_fp_values.ts, or null when the CFG can't be
 *  followed. */
export function fp_model(chunk: string): FpModel | null {
	return build_model(chunk);
}

/** The FP registers live just after a line, for a model from fp_model. A call
 *  counts as reading d4–d7 only where one of them can hold something. */
export function fp_units_after(m: FpModel): (line: number) => Set<number> | null {
	const after = live_after(m as ChunkModel, []);
	const empty = unset_args(m);
	return (line) => {
		const live = after[line];
		if (!live) return null;
		const out = new Set<number>();
		for (let u = 0; u < 32; u++) if (live.has(u) && !empty(line, u)) out.add(u);
		return out;
	};
}

/**
 * Whether a register in d4–d7 holds nothing just after a line: on every path
 * there, a call came after the last line that names it. A call overwrites the
 * scratch registers and returns nothing in these four (asm_call_clobbers.ts,
 * which keeps values across calls, runs after every pass that asks).
 */
function unset_args(m: FpModel): (line: number, unit: number) => boolean {
	const HIGH_ARGS = 0b11110000;
	const through = (b: number, set: number, to: number): number => {
		for (let i = m.blocks[b].start; i <= to; i++) {
			if (m.kind[i] !== "instr") continue;
			const op = m.parsed[i]?.op;
			if (op === "bl" || op === "blr") set = 0;
			for (const u of text_fp_units(m.lines[i])) set |= (1 << u) & HIGH_ARGS;
		}
		return set;
	};
	// What may be set where each block starts; all four on entry.
	const at_start = m.blocks.map((_, b) => (b === 0 ? HIGH_ARGS : 0));
	const reached = m.blocks.map((_, b) => b === 0);
	const work = [0];
	for (let b = work.pop(); b !== undefined; b = work.pop()) {
		const set = through(b, at_start[b], m.blocks[b].end);
		for (const next of m.blocks[b].succ) {
			if (reached[next] && (at_start[next] | set) === at_start[next]) continue;
			reached[next] = true;
			at_start[next] |= set;
			work.push(next);
		}
	}
	return (line, unit) => {
		if (unit < 4 || unit > 7) return false;
		const b = m.blocks.findIndex((x) => x.start <= line && line <= x.end);
		return b >= 0 && reached[b] && (through(b, at_start[b], line) & (1 << unit)) === 0;
	};
}

/** Next live instruction line in the same block, or -1. */
function next_instr(m: ChunkModel, i: number, deleted: boolean[], block_end: number): number {
	for (let j = i + 1; j <= block_end; j++) {
		if (m.kind[j] === "label") return -1;
		if (m.kind[j] === "instr" && !deleted[j]) return j;
	}
	return -1;
}

/** The staging folds. Returns rewritten line texts (index → text). */
function fold(m: ChunkModel, deleted: boolean[]): Map<number, string> {
	const after = live_after(m, deleted);
	const out = new Map<number, string>();
	const touched = new Set<number>();
	for (const blk of m.blocks) {
		for (let i = blk.start; i <= blk.end; i++) {
			if (m.kind[i] !== "instr" || deleted[i] || touched.has(i)) continue;
			const I = m.parsed[i];
			const j = next_instr(m, i, deleted, blk.end);
			if (!I || j < 0 || touched.has(j)) continue;
			const J = m.parsed[j];
			if (!J) continue;
			const iop = I.operands;
			const jop = J.operands;
			// F1: `op dS, …` + `fmov dN, dS` (dS dead after) → `op dN, …`.
			if (
				J.op === "fmov" &&
				jop.length === 2 &&
				jop[0].kind === "reg" &&
				jop[1].kind === "reg" &&
				SCALAR_D_RE.test(jop[0].name) &&
				SCALAR_D_RE.test(jop[1].name) &&
				jop[0].name !== jop[1].name &&
				FOLDABLE_DEF_OPS.has(I.op) &&
				iop.length >= 2 &&
				iop[0].kind === "reg" &&
				iop[0].name === jop[1].name &&
				m.effects[i].deletable === "fp" &&
				m.effects[i].kill_fp.length === 1 &&
				!after[j]!.has(fp_unit(jop[1].name))
			) {
				out.set(i, rename_dest(m.lines[i], I.op, jop[0].name));
				deleted[j] = true;
				touched.add(i);
				touched.add(j);
				continue;
			}
			// F2: `fmov dT, dA` + `op dX, …dT…` (dT dead after, or redefined
			// by op) → `op dX, …dA…`.
			if (
				I.op === "fmov" &&
				iop.length === 2 &&
				iop[0].kind === "reg" &&
				iop[1].kind === "reg" &&
				SCALAR_D_RE.test(iop[0].name) &&
				SCALAR_D_RE.test(iop[1].name) &&
				iop[0].name !== iop[1].name &&
				FOLDABLE_DEF_OPS.has(J.op) &&
				J.op !== "ldr" &&
				J.op !== "ldur" &&
				m.effects[j].deletable === "fp" &&
				jop.length >= 2 &&
				jop[0].kind === "reg" &&
				SCALAR_D_RE.test(jop[0].name)
			) {
				const t = iop[0].name;
				const a = iop[1].name;
				const srcs = jop.slice(1);
				const reads_t = srcs.some((o) => o.kind === "reg" && o.name === t);
				const all_scalar = srcs.every(
					(o) => o.kind !== "reg" || fp_unit(o.name) !== fp_unit(t) || o.name === t,
				);
				const t_dead = jop[0].name === t || !after[j]!.has(fp_unit(t));
				if (reads_t && all_scalar && t_dead) {
					out.set(j, rename_sources(m.lines[j], J.op, t, a));
					deleted[i] = true;
					touched.add(i);
					touched.add(j);
					continue;
				}
			}
		}
	}
	return out;
}

/** Whole-register vector copy `mov vA.16b, vB.16b`. */
const VCOPY_RE = /^mov v(\d+)\.16b, v(\d+)\.16b$/;

function rename_unit(text: string, from: number, to: number): string {
	return text.replace(new RegExp(`\\b([vqdshb])${from}\\b`, "g"), (_m, p) => `${p}${to}`);
}

/**
 * F3: vector copy coalescing. `op vB, …` … `mov vA.16b, vB.16b` with A
 * untouched in between and B dead once A is next written: `op` writes A
 * directly, B's reads become A's, and the copy goes (unrolled
 * lane loops copy new lane values into the registers that carry them).
 */
function fold_vector_copies(m: ChunkModel, deleted: boolean[]): Map<number, string> {
	const after = live_after(m, deleted);
	const out = new Map<number, string>();
	for (const blk of m.blocks) {
		let last = -1;
		for (let i = blk.end; i >= blk.start; i--) {
			if (m.kind[i] === "instr" && !deleted[i]) {
				last = i;
				break;
			}
		}
		if (last < 0) continue;
		for (let mi = blk.start; mi <= blk.end; mi++) {
			if (m.kind[mi] !== "instr" || deleted[mi] || out.has(mi)) continue;
			const cm = VCOPY_RE.exec((out.get(mi) ?? m.lines[mi]).trim());
			if (!cm) continue;
			const a = Number(cm[1]);
			const b = Number(cm[2]);
			if (a === b) continue;
			const eff = (k: number): Effect | null =>
				m.kind[k] === "instr" && !deleted[k] ? m.effects[k] : null;
			// B's def: the last instruction before the copy that names B.
			let d = -1;
			let ok = true;
			for (let k = mi - 1; k >= blk.start; k--) {
				const e = eff(k);
				if (!e) continue;
				if (out.has(k)) {
					ok = false;
					break;
				}
				const kills_b = e.kill_fp.includes(b);
				const names_a = e.use_fp.includes(a) || e.kill_fp.includes(a);
				if (kills_b) {
					d = k;
					break;
				}
				if (names_a) {
					ok = false;
					break;
				}
			}
			if (!ok || d < 0) continue;
			const de = m.effects[d];
			const dp = m.parsed[d];
			if (!dp || de.deletable !== "fp" || de.kill_fp.length !== 1 || !FOLDABLE_DEF_OPS.has(dp.op))
				continue;
			// The def may read A (read before write) but must not otherwise
			// name it as a destination.
			// After the copy: B's reads come before A's next write, and B is
			// dead from its next def or the block's end on.
			const renames: number[] = [];
			let a_written = false;
			let b_ends = false;
			for (let k = mi + 1; k <= blk.end && ok; k++) {
				const e = eff(k);
				if (!e) continue;
				if (out.has(k)) {
					ok = false;
					break;
				}
				if (e.use_fp.includes(b)) {
					if (a_written) ok = false;
					renames.push(k);
				}
				if (e.kill_fp.includes(b)) {
					b_ends = true;
					break;
				}
				// An op that updates B in place (`add v0.2d, v0.2d, v1.2d`, an
				// accumulator) leaves the copy in A behind: they part here.
				if (writes_unit(m, k, b)) ok = false;
				if (writes_unit(m, k, a) || e.ret) a_written = true;
			}
			if (!ok) continue;
			if (!b_ends && after[last]!.has(b)) continue;
			// Reads of B between its def and the copy.
			for (let k = d + 1; k < mi; k++) if (eff(k)?.use_fp.includes(b)) renames.push(k);
			const { indent, args } = split_operands(m.lines[d], dp.op);
			args[0] = rename_unit(args[0], b, a);
			out.set(d, `${indent}${dp.op} ${args.join(", ")}`);
			for (const k of renames) {
				// Only B's reads move: a defining line keeps its destination
				// (stores and compares name B as a source in every slot).
				const kp = m.parsed[k];
				if (!kp || m.effects[k].kill_fp.length === 0) {
					out.set(k, rename_unit(m.lines[k], b, a));
					continue;
				}
				const sp = split_operands(m.lines[k], kp.op);
				for (let q = 1; q < sp.args.length; q++) sp.args[q] = rename_unit(sp.args[q], b, a);
				out.set(k, `${sp.indent}${kp.op} ${sp.args.join(", ")}`);
			}
			deleted[mi] = true;
		}
	}
	return out;
}

/**
 * F4: FP frame slots in dead FP registers. A whole-word slot (every access
 * a single 8-byte `str`/`ldr` of a d- or x-register at its exact offset,
 * at least one of them a d-register, below the lowest escape) that is not
 * live at entry rides a caller-saved FP register R over its live range —
 * the lines after which the slot is live — when no call or unparsed line
 * sits on the range, R is live after none of them, and none of them names
 * R in any spelling (lane writes and accumulators write without killing).
 * Live stores become `fmov dR, src`, loads `fmov dst, dR`; a store nothing
 * reads goes. Unrolled copies spill their float locals this way, and the
 * staging folds then forward the fmovs.
 */
const FP_SCRATCH = [16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 26, 27, 28, 29, 30, 31, 7, 6, 5, 4];
const SLOT_STR_RE = /^(?:str|stur) ([dx]\d+|xzr), \[x29, #(\d+)\]$/;
const SLOT_LDR_RE = /^(?:ldr|ldur) ([dx]\d+), \[x29, #(\d+)\]$/;

function promote_fp_slots(m: ChunkModel, deleted: boolean[]): Map<number, string> {
	const out = new Map<number, string>();
	if (!fp_slot_promotion_on || !m.track_slots || m.blocks.length === 0) return out;
	// Per granule: its accesses, or null once anything else touches it.
	const acc = new Map<number, { i: number; st: boolean; reg: string }[] | null>();
	for (let i = 0; i < m.lines.length; i++) {
		if (m.kind[i] !== "instr" || deleted[i]) continue;
		const e = m.effects[i];
		if (!e) continue;
		const t = m.lines[i].trim();
		const sm = SLOT_STR_RE.exec(t);
		const lm = sm ? null : SLOT_LDR_RE.exec(t);
		const plain = sm ?? lm;
		for (const r of [e.use_slot, e.kill_slot]) {
			if (!r) continue;
			for (const g of granules_overlapping(r)) {
				if (plain && Number(plain[2]) === g * 8 && r[1] === 8) {
					const list = acc.get(g);
					if (list === null) continue;
					const entry = { i, st: !!sm, reg: plain[1] };
					if (list) {
						if (!list.some((x) => x.i === i)) list.push(entry);
					} else acc.set(g, [entry]);
				} else {
					acc.set(g, null);
				}
			}
		}
	}
	let after: (Live | null)[] | null = null;
	let live_in: Live[] | null = null;
	const taken = new Map<number, Set<number>>();
	for (const [g, list] of acc) {
		if (!list || !list.some((x) => x.reg.startsWith("d"))) continue;
		if ((g + 1) * 8 > m.escape_from) continue;
		const bit = m.granule.get(g);
		if (bit === undefined) continue;
		after ??= live_after(m, deleted);
		live_in ??= block_live_in(m, deleted);
		if (live_in[0].has(bit)) continue;
		const range: number[] = [];
		let ok = true;
		for (let i = 0; i < m.lines.length && ok; i++) {
			const la = after[i];
			if (!la || !la.has(bit)) continue;
			range.push(i);
			const p = m.parsed[i];
			if (!p || p.op === "bl" || p.op === "blr" || p.op === "svc" || p.op === "ret") ok = false;
		}
		if (!ok || range.length === 0) continue;
		const own = new Set(list.map((x) => x.i));
		const r = FP_SCRATCH.find((u) => {
			const busy = taken.get(u);
			for (const i of range) {
				if (busy?.has(i)) return false;
				if (after![i]!.has(u)) return false;
				if (own.has(i)) continue;
				if (text_fp_units(m.lines[i]).includes(u)) return false;
			}
			return true;
		});
		if (r === undefined) continue;
		const set = taken.get(r) ?? new Set<number>();
		for (const i of range) set.add(i);
		taken.set(r, set);
		const live_set = new Set(range);
		for (const x of list) {
			const indent = m.lines[x.i].match(/^\s*/)?.[0] ?? "";
			if (x.st) {
				if (!live_set.has(x.i)) {
					deleted[x.i] = true;
					continue;
				}
				out.set(x.i, `${indent}fmov d${r}, ${x.reg}`);
			} else {
				out.set(x.i, `${indent}fmov ${x.reg}, d${r}`);
			}
		}
	}
	return out;
}

/**
 * F5/F6: straight-line memory forwarding through a non-frame base. A plain
 * single-register FP access `ldr|ldur|str|stur dN|qN, [xB, #k]` (xB not
 * x29/sp) makes the bytes [k, k+size) of xB's object equal to register N.
 * Facts die at a write of xB, a store through any other non-frame base
 * (it may alias), a call or unparsed line, and an overlapping same-base
 * store. A later load of the same bytes then reads the register instead:
 *
 * - when N is unchanged in between, the load becomes a register copy;
 * - otherwise N's def (the store's feeding def, or the earlier load
 *   itself) is renamed to a register R dead and unnamed over the whole
 *   stretch — the load's own destination when possible, which deletes it.
 *
 * F6: a store that a later same-block, same-bytes store overwrites, with
 * no load that could read it in between, goes.
 */
interface MemAccess {
	store: boolean;
	unit: number;
	base: string;
	off: number;
	size: number;
}

const MEM_FWD_RE = /^(ldr|ldur|str|stur) ([dq])(\d+), \[(x\d+)(?:, #(-?\d+))?\]$/;

function mem_access(text: string): MemAccess | null {
	const mm = MEM_FWD_RE.exec(text.trim());
	if (!mm || mm[4] === "x29") return null;
	return {
		store: mm[1] === "str" || mm[1] === "stur",
		unit: Number(mm[3]),
		base: mm[4],
		off: Number(mm[5] ?? "0"),
		size: mm[2] === "q" ? 16 : 8,
	};
}

/** Does line k write FP unit u in any way (whole, lane, accumulate)? */
function writes_unit(m: ChunkModel, k: number, u: number): boolean {
	const e = m.effects[k];
	if (!e) return false;
	if (e.kill_fp.includes(u)) return true;
	const p = m.parsed[k];
	if (!p) return text_fp_units(m.lines[k]).includes(u);
	if (STORE_OPS.has(p.op) || p.op.startsWith("fcmp") || p.op.startsWith("fccmp")) return false;
	const first = p.operands[0];
	if (first && first.kind === "reg" && fp_unit(first.name) === u) return true;
	if (LOAD_OPS.has(p.op)) {
		for (const o of p.operands) if (o.kind === "reg" && fp_unit(o.name) === u) return true;
	}
	return false;
}

/** GPRs line k writes (x-view), write-back bases included. */
function gpr_writes(p: AsmInstruction): Set<string> {
	const out = new Set<string>();
	for (const d of exact_defs(p)) {
		const n = gpr_num(d);
		if (n >= 0) out.add(`x${n}`);
	}
	for (const o of p.operands) if (o.kind === "mem" && o.writeback !== undefined) out.add(o.base);
	return out;
}

function is_frame_base(o: Operand | undefined): boolean {
	return !!o && o.kind === "mem" && (o.base === "x29" || o.base === "sp");
}

/**
 * Base identities for one block: every GPR maps to (identity, offset) —
 * `mov xA, xB` shares xB's identity, `add xA, xB, #k` adds k, any other
 * write mints a fresh identity. Returns each line's memory base as
 * identity + offset (accesses through copies of one pointer compare
 * equal; a redefined base never matches its old value).
 */
function base_identities(
	m: ChunkModel,
	deleted: boolean[],
	blk: { start: number; end: number },
): Map<number, { id: string; off: number }> {
	const cur = new Map<string, { id: string; off: number }>();
	let fresh = 0;
	const get = (r: string): { id: string; off: number } => {
		let v = cur.get(r);
		if (!v) {
			v = { id: `${r}@in`, off: 0 };
			cur.set(r, v);
		}
		return v;
	};
	const out = new Map<number, { id: string; off: number }>();
	for (let i = blk.start; i <= blk.end; i++) {
		if (m.kind[i] !== "instr" || deleted[i]) continue;
		const p = m.parsed[i];
		if (!p) {
			cur.clear();
			fresh++;
			continue;
		}
		const mem = p.operands.find((o) => o.kind === "mem");
		if (mem && mem.kind === "mem" && mem.base !== "x29" && mem.base !== "sp") {
			out.set(i, get(mem.base));
		}
		const t = m.lines[i].trim();
		const mv = /^mov (x\d+), (x\d+)$/.exec(t);
		const ad = /^add (x\d+), (x\d+), #(\d+)$/.exec(t);
		if (mv && mv[2] !== "sp") {
			cur.set(mv[1], get(mv[2]));
			continue;
		}
		if (ad && ad[2] !== "sp" && ad[2] !== "x29") {
			const b = get(ad[2]);
			cur.set(ad[1], { id: b.id, off: b.off + Number(ad[3]) });
			continue;
		}
		for (const g of gpr_writes(p)) cur.set(g, { id: `${g}@${++fresh}`, off: 0 });
	}
	return out;
}

function mem_key(a: MemAccess, b: { id: string; off: number }): { id: string; off: number } {
	return { id: b.id, off: b.off + a.off };
}

function forward_memory(m: ChunkModel, deleted: boolean[]): Map<number, string> {
	const out = new Map<number, string>();
	if (!m.track_slots) return out;
	let after: (Live | null)[] | null = null;
	const touched = new Set<number>();
	for (const blk of m.blocks) {
		const ids = base_identities(m, deleted, blk);
		// Available facts per canonical (identity, offset, size).
		const avail = new Map<string, { line: number; a: MemAccess; id: string; off: number }>();
		for (let i = blk.start; i <= blk.end; i++) {
			if (m.kind[i] !== "instr" || deleted[i]) continue;
			const p = m.parsed[i];
			if (!p || p.op === "bl" || p.op === "blr" || p.op === "svc") {
				avail.clear();
				continue;
			}
			const a = mem_access(m.lines[i]);
			const base = ids.get(i);
			const k = a && base ? mem_key(a, base) : null;
			const key = a && k ? `${k.id}#${k.off}#${a.size}` : "";
			if (a && k && !a.store) {
				const e = avail.get(key);
				if (e && !touched.has(i)) {
					after ??= live_after(m, deleted);
					const r = try_forward(m, deleted, after, blk, e.line, e.a, i, a, touched);
					if (r) {
						for (const [kk, t] of r) out.set(kk, t);
						break; // the block's facts are stale now; next round
					}
				}
			}
			const mem_idx = p.operands.findIndex((o) => o.kind === "mem");
			if (STORE_OPS.has(p.op) && mem_idx > 0 && !is_frame_base(p.operands[mem_idx])) {
				if (a && k) {
					for (const [kk, v] of avail) {
						if (v.id !== k.id) {
							avail.delete(kk); // another object may alias
							continue;
						}
						if (v.off < k.off + a.size && k.off < v.off + v.a.size) avail.delete(kk);
					}
				} else {
					avail.clear();
				}
			} else if (
				!STORE_OPS.has(p.op) &&
				!LOAD_OPS.has(p.op) &&
				p.operands.some((o) => o.kind === "mem")
			) {
				avail.clear();
			}
			if (a && k) avail.set(key, { line: i, a, id: k.id, off: k.off });
		}
	}
	return out;
}

function try_forward(
	m: ChunkModel,
	deleted: boolean[],
	after: (Live | null)[],
	blk: { start: number; end: number },
	pl: number,
	pa: MemAccess,
	L: number,
	la: MemAccess,
	touched: Set<number>,
): Map<number, string> | null {
	const u = pa.unit;
	const D = la.unit;
	const ind = (k: number): string => m.lines[k].match(/^\s*/)?.[0] ?? "";
	const copy = (dst: number, src: number): string =>
		la.size === 16 ? `mov v${dst}.16b, v${src}.16b` : `fmov d${dst}, d${src}`;
	let changed = false;
	for (let k = pl + 1; k < L; k++) {
		if (m.kind[k] !== "instr" || deleted[k]) continue;
		if (touched.has(k)) return null;
		if (writes_unit(m, k, u)) {
			changed = true;
			break;
		}
	}
	if (!changed) {
		const res = new Map<number, string>();
		if (D === u) {
			deleted[L] = true;
		} else {
			res.set(L, `${ind(L)}${copy(D, u)}`);
		}
		touched.add(L);
		return res;
	}
	// Rename u's def feeding the producer.
	let d = -1;
	if (!pa.store) {
		d = pl;
	} else {
		for (let k = pl - 1; k >= blk.start; k--) {
			if (m.kind[k] !== "instr" || deleted[k]) continue;
			if (writes_unit(m, k, u)) {
				d = k;
				break;
			}
		}
	}
	if (d < 0 || touched.has(d)) return null;
	const de = m.effects[d];
	const dp = m.parsed[d];
	if (!dp || de.deletable !== "fp" || de.kill_fp.length !== 1 || de.kill_fp[0] !== u) return null;
	if (!FOLDABLE_DEF_OPS.has(dp.op)) return null;
	// u's value from d: its reads until u is rewritten.
	const renames: number[] = [];
	let seg_end = -1;
	const blk_end = blk.end;
	for (let k = d + 1; k <= blk_end; k++) {
		if (m.kind[k] !== "instr" || deleted[k]) continue;
		const e = m.effects[k];
		const reads = e.use_fp.includes(u);
		const writes = writes_unit(m, k, u);
		if (reads) renames.push(k);
		if (writes) {
			seg_end = k;
			break;
		}
		if (e.ret) return null;
	}
	if (seg_end < 0) {
		// u's value from d must die inside the block.
		let lastk = blk_end;
		while (lastk > d && (m.kind[lastk] !== "instr" || deleted[lastk])) lastk--;
		const la_end = after[lastk];
		if (!la_end || la_end.has(u)) return null;
	}
	const last = Math.max(L, ...renames);
	const rename_set = new Set(renames);
	const free = (R: number): boolean => {
		if (R === u) return false;
		for (let k = d; k <= last; k++) {
			if (m.kind[k] !== "instr" || deleted[k]) continue;
			if (touched.has(k)) return false;
			if (k < last) {
				const a = after[k];
				if (!a || a.has(R)) return false;
			}
			if (k === d || k === L) continue;
			if (text_fp_units(m.lines[k]).includes(R)) return false;
		}
		// The def itself must not read R.
		if (m.effects[d].use_fp.includes(R)) return false;
		return true;
	};
	const R = [D, ...FP_SCRATCH].find((r) => free(r));
	if (R === undefined) return null;
	const res = new Map<number, string>();
	const { indent, args } = split_operands(m.lines[d], dp.op);
	args[0] = rename_unit(args[0], u, R);
	res.set(d, `${indent}${dp.op} ${args.join(", ")}`);
	for (const k of rename_set) {
		if (k === L) continue;
		const kp = m.parsed[k];
		if (!kp || !writes_unit(m, k, u) || STORE_OPS.has(kp.op)) {
			res.set(k, rename_unit(m.lines[k], u, R));
			continue;
		}
		const sp = split_operands(m.lines[k], kp.op);
		for (let q = 1; q < sp.args.length; q++) sp.args[q] = rename_unit(sp.args[q], u, R);
		res.set(k, `${sp.indent}${kp.op} ${sp.args.join(", ")}`);
	}
	if (R === D) deleted[L] = true;
	else res.set(L, `${ind(L)}${copy(D, R)}`);
	for (let k = d; k <= last; k++) touched.add(k);
	return res;
}

function dead_memory_stores(m: ChunkModel, deleted: boolean[]): number {
	if (!m.track_slots) return 0;
	let n = 0;
	for (const blk of m.blocks) {
		const ids = base_identities(m, deleted, blk);
		for (let i = blk.start; i <= blk.end; i++) {
			if (m.kind[i] !== "instr" || deleted[i]) continue;
			const a = mem_access(m.lines[i]);
			const ab = ids.get(i);
			if (!a || !a.store || !ab) continue;
			const ka = mem_key(a, ab);
			for (let k = i + 1; k <= blk.end; k++) {
				if (m.kind[k] !== "instr" || deleted[k]) continue;
				const p = m.parsed[k];
				if (!p || p.op === "bl" || p.op === "blr" || p.op === "svc" || p.op === "ret") break;
				const b = mem_access(m.lines[k]);
				const bb = ids.get(k);
				if (b && bb && b.store) {
					const kb = mem_key(b, bb);
					if (kb.id === ka.id && kb.off === ka.off && b.size >= a.size) {
						deleted[i] = true;
						n++;
						break;
					}
				}
				const mem_idx = p.operands.findIndex((o) => o.kind === "mem");
				if (mem_idx >= 0 && !is_frame_base(p.operands[mem_idx]) && !STORE_OPS.has(p.op)) {
					// A load of the same object's other bytes cannot read it.
					if (b && bb && !b.store) {
						const kb = mem_key(b, bb);
						if (kb.id === ka.id && (kb.off + b.size <= ka.off || ka.off + a.size <= kb.off))
							continue;
					}
					break; // a load (or anything else) that may read it
				}
			}
		}
	}
	return n;
}

/**
 * F7: forward a register copy into its readers. `mov vA.16b, vB.16b` (or
 * `fmov dA, dB`) whose A is read later while B still holds the value: the
 * reads of A up to A's next write become reads of B, when B is not written
 * in between and A's copied value is not live past the block. The copy
 * then dies. A scalar `fmov` zeroes A's upper half, so only scalar-spelled
 * (d/s) reads are renamed for it.
 */
const SCALAR_COPY_RE = /^fmov d(\d+), d(\d+)$/;

function forward_copies(m: ChunkModel, deleted: boolean[]): Map<number, string> {
	const out = new Map<number, string>();
	let after: (Live | null)[] | null = null;
	const touched = new Set<number>();
	for (const blk of m.blocks) {
		for (let c = blk.start; c <= blk.end; c++) {
			if (m.kind[c] !== "instr" || deleted[c] || touched.has(c)) continue;
			const t = m.lines[c].trim();
			const vm = VCOPY_RE.exec(t);
			const sm = vm ? null : SCALAR_COPY_RE.exec(t);
			const cm = vm ?? sm;
			if (!cm) continue;
			const A = Number(cm[1]);
			const B = Number(cm[2]);
			if (A === B) continue;
			const reads: number[] = [];
			let ok = true;
			let ended = false;
			for (let k = c + 1; k <= blk.end && ok; k++) {
				if (m.kind[k] !== "instr" || deleted[k]) continue;
				if (touched.has(k)) {
					ok = false;
					break;
				}
				const e = m.effects[k];
				if (e.ret) {
					ok = false;
					break;
				}
				const op = m.parsed[k]?.op;
				if (op === "bl" || op === "blr" || op === "svc") {
					// The call may read A as an argument and write it as the
					// result: what follows no longer reads the copy. Above the
					// argument and callee-saved registers, A just dies here.
					if (A >= 16) ended = true;
					else ok = false;
					break;
				}
				const rA = e.use_fp.includes(A);
				const wA = writes_unit(m, k, A);
				// A line the parser doesn't model (`bit`) may update A in place:
				// its first operand can't take B's name.
				if (wA && !m.parsed[k]) {
					ok = false;
					break;
				}
				if (rA) {
					if (
						sm &&
						/\b[vq]/.test(m.lines[k].replace(/\b[ds]\d+\b/g, "")) &&
						new RegExp(`\\b[vq]${A}\\b`).test(m.lines[k])
					) {
						ok = false; // a vector read of a scalar copy
						break;
					}
					reads.push(k);
				}
				if (wA) {
					ended = true;
					break;
				}
				if (writes_unit(m, k, B) && !wA) {
					// B changes while A's copy may still be read later.
					after ??= live_after(m, deleted);
					const la = after[k];
					if (!la || la.has(A)) ok = false;
					ended = true;
					break;
				}
			}
			if (!ok || reads.length === 0) continue;
			if (!ended) {
				after ??= live_after(m, deleted);
				let lastk = blk.end;
				while (lastk > c && (m.kind[lastk] !== "instr" || deleted[lastk])) lastk--;
				const la = after[lastk];
				if (!la || la.has(A)) continue;
			}
			for (const k of reads) {
				const kp = m.parsed[k];
				let text: string;
				if (kp && writes_unit(m, k, A) && !STORE_OPS.has(kp.op)) {
					const sp = split_operands(m.lines[k], kp.op);
					for (let q = 1; q < sp.args.length; q++) sp.args[q] = rename_unit(sp.args[q], A, B);
					text = `${sp.indent}${kp.op} ${sp.args.join(", ")}`;
				} else {
					text = rename_unit(m.lines[k], A, B);
				}
				out.set(k, text);
				touched.add(k);
			}
			touched.add(c);
		}
	}
	return out;
}

function split_operands(text: string, op: string): { indent: string; args: string[] } {
	const indent = text.match(/^\s*/)?.[0] ?? "";
	const body = text.trim().slice(op.length).trim();
	const args = body.split(/,(?![^[]*\])/).map((s) => s.trim());
	return { indent, args };
}

function rename_dest(text: string, op: string, dest: string): string {
	const { indent, args } = split_operands(text, op);
	args[0] = dest;
	return `${indent}${op} ${args.join(", ")}`;
}

function rename_sources(text: string, op: string, from: string, to: string): string {
	const { indent, args } = split_operands(text, op);
	for (let k = 1; k < args.length; k++) if (args[k] === from) args[k] = to;
	return `${indent}${op} ${args.join(", ")}`;
}

const HAS_FP_RE = /\b[vqd]\d+\b/;
const HAS_FRAME_STORE_RE = /\b(?:stn?p|stu?r[bh]?) [^\n]*\[x29\b/;

function optimize_chunk(chunk: string): string {
	if (!HAS_FP_RE.test(chunk) && !HAS_FRAME_STORE_RE.test(chunk)) return chunk;
	const m = build_model(chunk);
	if (!m) return chunk;
	const deleted: boolean[] = m.lines.map(() => false);
	let any = false;
	// Each round folds at most one copy per stretch of a block, so a
	// dozen lane copies in one stretch take a dozen rounds.
	for (let round = 0; round < 64; round++) {
		let changed = sweep(m, deleted) > 0;
		const rewrites = fold(m, deleted);
		if (rewrites.size === 0)
			for (const [k, t] of fold_vector_copies(m, deleted)) rewrites.set(k, t);
		if (rewrites.size === 0 && !changed && mem_forward_on)
			for (const [k, t] of forward_copies(m, deleted)) rewrites.set(k, t);
		if (rewrites.size === 0 && !changed && mem_forward_on) {
			for (const [k, t] of forward_memory(m, deleted)) rewrites.set(k, t);
			if (dead_memory_stores(m, deleted) > 0) changed = true;
		}
		if (rewrites.size === 0 && !changed)
			for (const [k, t] of promote_fp_slots(m, deleted)) rewrites.set(k, t);
		if (rewrites.size > 0) {
			changed = true;
			for (const [i, t] of rewrites) {
				m.lines[i] = t;
				// Re-derive the rewritten line's effect (its operands moved).
				const p = parse_asm_instruction_shared(t, i + 1);
				m.parsed[i] = p;
				m.effects[i] = effect_of(p, t);
			}
		}
		if (!changed) break;
		any = true;
	}
	if (!any) return chunk;
	return m.lines.filter((_, i) => !deleted[i]).join("\n");
}

const fp_memo = new_chunk_memo();

export function eliminate_dead_fp_values(code: string): string {
	return join_lines(eliminate_dead_fp_values_lines(split_lines(code)));
}

/** eliminate_dead_fp_values over lines: returns `input` itself when nothing changed. */
export function eliminate_dead_fp_values_lines(input: string[]): string[] {
	if (!fp_dce_on) return input;
	const lines = input.slice();
	const out: string[] = [];
	// The pass runs several times per build: a function unchanged since an
	// earlier run gets that run's answer (memo.ts).
	const memo = chunk_memo(fp_memo);
	const flags = `${mem_forward_on ? 1 : 0}${fp_slot_promotion_on ? 1 : 0}`;
	for (const [s, e] of function_chunk_bounds(lines)) {
		const chunk = lines.slice(s, e).join("\n");
		const key = flags + chunk;
		const hit = memo.get(key);
		if (hit !== undefined) {
			out.push(hit ?? chunk);
			continue;
		}
		const result = optimize_chunk(chunk);
		memo.set(key, result === chunk ? null : result);
		out.push(result);
	}
	return out;
}
