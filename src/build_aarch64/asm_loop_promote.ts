/**
 * Loop-carried slot promotion over lifted assembly (ASM_PLAN_4 item 2,
 * tranche 2: the mul_carry-class carry slot round-trips).
 *
 * A scalar written AND read inside an innermost loop body lives in a frame
 * slot because the allocator's pools are function-wide (the carry is live
 * into the loop header, so the caller-saved extension pool is forbidden,
 * its raw textual reads sit below MIN_READS, and it is written — the
 * loop-invariant route refuses it). Every iteration pays `ldr`/`str`
 * round-trips: the D4-multiply carry block is seven instructions with four
 * memory ops on `[x29, #288]`.
 *
 * Inside a call-free, branch-free loop CYCLE the slot's value can live in
 * a caller-saved scratch register instead:
 *
 * - the entry load is inserted before the header label (fall-through only —
 *   the back-edge skips it, so the register stays current across
 *   iterations);
 * - every 64-bit `ldr xR, [x29, #N]` becomes `mov xR, x16` and every
 *   `str xS, [x29, #N]` becomes `mov x16, xS` — register renames, zero
 *   memory ops per iteration;
 * - a sync store is inserted after each exit label (the conditional exits
 *   land outside the cycle), so post-loop reads of the slot see the final
 *   value;
 * - the copy coalescer (running after) folds the renamed moves into the
 *   consuming instructions.
 *
 * The carry-INCREMENT collapse rides here too: the flag-form tail
 * `cset xT, cc / mov xA, x16 / add xA, xA, xT / mov x16, xA` is exactly
 * `cinc x16, x16, cc` — the flags are untouched by the removed moves.
 *
 * Soundness model:
 *
 * - Cycles are [label L … `b L`] ranges with no `bl`/`blr`/`svc`/`ret`
 *   (calls clobber x16/x17). Inner labels and branches are fine (the
 *   provenance rule below keeps outside jumps out); a cycle containing an
 *   already-promoted one is skipped, so promotion is innermost-first.
 * - Single entry: every jump to the header label — or to any label
 *   inside the cycle — must originate inside the cycle. Exits are every
 *   jump from inside to a label outside, conditional or not (a `break`
 *   is an unconditional `b` past the loop). Single-writer exits: every
 *   jump to an exit-target label must originate inside the cycle, so the
 *   sync store can never run with a stale register (other entries would
 *   need their own sync).
 * - Write candidates are 64-bit `ldr`/`str`-only `[x29, #imm]` accesses
 *   with at least one store in the cycle; ANY other access shape anywhere
 *   in the function (sub-width load/store, ldp/stp, or an
 *   `add xK, x29, #imm` address escape) disqualifies the slot. Read-only
 *   candidates tolerate other shapes outside the cycle (see below); an
 *   address escape still disqualifies them.
 * - The promotion register must appear nowhere in the cycle (the panic
 *   nodes use x16, but only in terminal panic paths that never join the
 *   promoted region — a use inside the cycle is the conservative
 *   refusal).
 * - `mov` renames cannot clobber flags, so the cset→cinc fold keeps the
 *   flag provenance of the preceding `adds`/`subs` intact.
 *
 * Runs BEFORE coalesce_copies (the renames feed its substitution).
 * Kill-switch: `set_loop_slot_promotion_enabled(false)` returns the text
 * unchanged.
 */

import { join_lines, split_lines } from "../build_common/asm_lines.ts";
import { analyze_function_at_lines, function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import type { AsmInstruction } from "./asm_ir.ts";
import { is_alias_line, is_cond } from "./asm_ir.ts";
import { exact_defs, reads_of, xw_live } from "./asm_liveness.ts";
// Read-only consumer: the memoized shared object (no per-call clone).
import { parse_asm_instruction_shared as parse_asm_instruction } from "./lift_asm.ts";

let loop_promote_on = true;

export function loop_slot_promotion_enabled(): boolean {
	return loop_promote_on;
}

export function set_loop_slot_promotion_enabled(enabled: boolean): void {
	loop_promote_on = enabled;
}

const PROMO_REGS = ["x16", "x17"];
// Caller-saved registers a call-free cycle may borrow when exact liveness
// shows them dead at its header (the NIR extension pool x12–x15 first, then
// the argument registers past x2, which the emitter stages through least).
const EXTRA_PROMO_REGS = ["x15", "x14", "x13", "x12", "x7", "x6", "x5", "x4", "x3"];

/** True when the address register `reg` that line `i` computes is
 *  overwritten before anything reads it (the compound-assignment
 *  lowering's `add x1, x29, #N` whose `ldr x1, [x1]` a forwarding pass
 *  already rewrote to `[x29, #N]`). Such a dead address is no escape of
 *  the slot. The scan walks the single path forward — through fall-through
 *  labels and unconditional `b`s (`label_pos` resolves them) — and a
 *  conditional branch, call or unparsed line counts as a read. */
function address_dies_unread(
	lines: string[],
	i: number,
	reg: string,
	label_pos: Map<string, number>,
): boolean {
	const n = reg.slice(1);
	const names = (xs: string[]) => xs.some((r) => r === `x${n}` || r === `w${n}`);
	let j = i + 1;
	for (let steps = 0; steps < 32 && j < lines.length; steps++, j++) {
		const t = lines[j].trim();
		if (!t || t.startsWith("//") || label_of(lines[j])) continue;
		if (t.startsWith(".")) return false;
		const instr = parse_asm_instruction(lines[j], j + 1);
		if (!instr) return false;
		if (instr.op === "b") {
			const target = instr.operands.find((o) => o.kind === "label");
			const pos = target ? label_pos.get((target as { name: string }).name) : undefined;
			if (pos === undefined) return false;
			j = pos;
			continue;
		}
		if (instr.op === "bl" || instr.op === "blr" || instr.op === "br" || instr.op === "ret") {
			return false;
		}
		if (instr.op.startsWith("b.") || instr.op.startsWith("cb") || instr.op.startsWith("tb")) {
			return false;
		}
		if (names(reads_of(instr))) return false;
		if (names(exact_defs(instr))) return true;
	}
	return false;
}

function label_of(text: string): string | null {
	const m = /^([A-Za-z_.$][\w.$]*):$/.exec(text.trim());
	return m ? m[1] : null;
}

function mem_slot(instr: AsmInstruction): { base: string; off: string; form: string } | null {
	for (const o of instr.operands) {
		if (
			o.kind === "mem" &&
			o.writeback === undefined &&
			o.base === "x29" &&
			o.offset?.kind === "imm"
		) {
			return { base: o.base, off: o.offset.value.toString(), form: instr.op };
		}
	}
	return null;
}

/** Bytes an access moves: by mnemonic and its first register's width. */
function access_bytes(instr: AsmInstruction): number {
	const op = instr.op;
	if (op.endsWith("b")) return 1;
	if (op.endsWith("h")) return 2;
	const r = instr.operands[0];
	const name = r?.kind === "reg" ? r.name : "x";
	const one = name[0] === "q" ? 16 : name[0] === "w" || name[0] === "s" ? 4 : 8;
	return op === "stp" || op === "ldp" ? one * 2 : one;
}

/** The [lo, hi) frame byte ranges the cycle's stores write, or null when
 *  some store could reach the frame at an unknown offset (`[x29, xR]`, or
 *  a non-pushing `[sp, …]` store: sp may sit below x29 here). */
function cycle_frame_writes(
	parsed: (AsmInstruction | null)[],
	head: number,
	end: number,
): [number, number][] | null {
	const out: [number, number][] = [];
	for (let j = head + 1; j < end; j++) {
		const instr = parsed[j];
		if (!instr || !instr.op.startsWith("st")) continue;
		for (const o of instr.operands) {
			if (o.kind !== "mem") continue;
			if (o.base === "sp") {
				const pushes =
					o.writeback !== undefined && o.offset?.kind === "imm" && Number(o.offset.value) < 0;
				if (!pushes) return null;
				continue;
			}
			if (o.base !== "x29") continue;
			if (o.writeback !== undefined || o.offset?.kind !== "imm") return null;
			const lo = Number(o.offset.value);
			out.push([lo, lo + access_bytes(instr)]);
		}
	}
	return out;
}

/** Every in-cycle access to `[x29, #off]` is a 64-bit `ldr x` (the only
 *  shape the renamer rewrites). */
function only_plain_x_loads(
	parsed: (AsmInstruction | null)[],
	head: number,
	end: number,
	off: string,
): boolean {
	for (let j = head + 1; j < end; j++) {
		const instr = parsed[j];
		if (!instr) continue;
		const m = mem_slot(instr);
		if (!m || m.base !== "x29" || m.off !== off) continue;
		const d = instr.operands[0];
		if (instr.op !== "ldr" || d?.kind !== "reg" || !d.name.startsWith("x") || d.width !== 64) {
			return false;
		}
	}
	return true;
}

/** The 64-bit x-register store/load forms eligible for renaming. */
const RENAME_FORMS = new Set(["ldr", "str"]);

/** Bytes a frame access moves, for overlap checks (`ldrsw` reads 4 bytes
 *  into an x register; pairs move two registers). */
function frame_access_bytes(instr: AsmInstruction): number {
	const op = instr.op;
	if (/^(?:ldrb|strb|ldrsb|ldurb|sturb|ldursb)$/.test(op)) return 1;
	if (/^(?:ldrh|strh|ldrsh|ldurh|sturh|ldursh)$/.test(op)) return 2;
	if (op === "ldrsw" || op === "ldursw") return 4;
	if (op === "ldpsw") return 8;
	const r = instr.operands[0];
	const name = r?.kind === "reg" ? r.name : "x";
	const one =
		name[0] === "q"
			? 16
			: name[0] === "w" || name[0] === "s"
				? 4
				: name[0] === "h"
					? 2
					: name[0] === "b"
						? 1
						: 8;
	return /^(?:ldp|stp|ldnp|stnp)$/.test(op) ? one * 2 : one;
}

/** The 32-bit slot shapes the int32 renamer rewrites: `str wS` (S may be
 *  wzr), the sign-extending `ldrsw xD`, and the zero-extending `ldr wD`. */
type WordShape = "store" | "sload" | "zload";

function word_shape(instr: AsmInstruction): WordShape | null {
	const r = instr.operands[0];
	if (r?.kind !== "reg") return null;
	if (instr.op === "str" && /^w(?:\d+|zr)$/.test(r.name)) return "store";
	if (instr.op === "ldrsw" && /^x\d+$/.test(r.name)) return "sload";
	if (instr.op === "ldr" && /^w\d+$/.test(r.name)) return "zload";
	return null;
}

/** The constant a large-frame shim staged in `reg` before line `i`
 *  (`mov xR, #N`, or the `movz`/`movk` pair), or null. asm_large_frame
 *  spells an out-of-range `[x29, #N]` as `mov x17, #N` + `[x29, x17]`.
 *  The staging `mov` need not be the immediately preceding line: the
 *  emitter can interleave unrelated instructions (e.g. a zeroing store
 *  between the `mov` and the access). Scan back over lines that neither
 *  name `reg` nor cross a control-flow boundary to its reaching move. */
function staged_offset(lines: string[], i: number, reg: string): number | null {
	const wreg = `w${reg.slice(1)}`;
	const names_reg = (t: string): boolean =>
		// A mention of the register in any role ends the straight-line
		// search: it may read or overwrite the staged constant.
		new RegExp(`\\b(?:${reg}|${wreg})\\b`).test(t);
	const boundary = (t: string): boolean =>
		/^[A-Za-z_.$][\w.$]*:/.test(t) ||
		t.startsWith(".") ||
		/^(?:b|b\.[a-z]+|bl|blr|br|ret|svc)\b/.test(t);
	for (let p = i - 1, steps = 0; p >= 0 && steps < 16; p--, steps++) {
		const t = lines[p].trim();
		if (!t || t.startsWith("//")) continue;
		const mv = new RegExp(`^mov ${reg}, #(\\d+)$`).exec(t);
		if (mv) return Number(mv[1]);
		const mk = new RegExp(`^movk ${reg}, #(\\d+), lsl #16$`).exec(t);
		if (mk) {
			for (let q = p - 1, qsteps = 0; q >= 0 && qsteps < 8; q--, qsteps++) {
				const u = lines[q].trim();
				if (!u || u.startsWith("//")) continue;
				const mz = new RegExp(`^movz ${reg}, #(\\d+)$`).exec(u);
				if (mz) return Number(mz[1]) + Number(mk[1]) * 65536;
				if (boundary(u) || names_reg(u)) return null;
			}
			return null;
		}
		if (boundary(t) || names_reg(t)) return null;
	}
	return null;
}

/** One `[x29, …]` access, for the int32 slot model. */
interface FrameAccess {
	line: number;
	/** Byte offset, or null for a register-offset/write-back access (any
	 *  frame byte). */
	lo: number | null;
	hi: number;
	shape: WordShape | null;
	/** Reads memory (any load). */
	read: boolean;
}

/** LSE read-modify-write atomics (`ldaddal`, `swpal`, `casal`, …). */
const ATOMIC_RMW_RE = /^(?:ldadd|ldclr|ldeor|ldset|swp|cas)/;

/** The instruction that last defines `reg` before line `at` on the
 *  straight line back to `stop` (exclusive), or null when a label (a join
 *  point), a call, a write-back of `reg` or `stop` comes first. */
function straight_def(
	parsed: (AsmInstruction | null)[],
	lines: string[],
	at: number,
	stop: number,
	reg: string,
): AsmInstruction | null {
	const n = reg.slice(1);
	const same = (r: string): boolean => (r[0] === "x" || r[0] === "w") && r.slice(1) === n;
	for (let k = at - 1; k > stop; k--) {
		if (label_of(lines[k])) return null;
		const instr = parsed[k];
		if (!instr) continue;
		if (instr.op === "bl" || instr.op === "blr" || instr.op === "svc") return null;
		for (const o of instr.operands) {
			if (o.kind === "mem" && o.writeback !== undefined && same(o.base)) return null;
		}
		if (exact_defs(instr).some(same)) return instr;
	}
	return null;
}

/** True when frame slot `k` (8 bytes) can never hold a frame address: every
 *  `[x29, …]` store that overlaps it is a 64-bit `str` of exactly the slot
 *  whose value comes, on its straight line, from a load or an immediate (a
 *  frame-derived `add xR, x29, #e`, a register copy or a call result could
 *  be one). The function must have no `[sp, …]` store other than a push
 *  (sp may alias the slot) and no unknown-offset frame store. */
function slot_never_holds_frame(
	parsed: (AsmInstruction | null)[],
	lines: string[],
	from: number,
	to: number,
	k: number,
): boolean {
	for (let i = from; i < to; i++) {
		const instr = parsed[i];
		if (!instr) continue;
		// LSE atomics write memory too.
		if (ATOMIC_RMW_RE.test(instr.op)) return false;
		if (!instr.op.startsWith("st")) continue;
		for (const o of instr.operands) {
			if (o.kind !== "mem") continue;
			if (o.base === "sp") {
				if (o.writeback !== undefined && o.offset?.kind === "imm" && Number(o.offset.value) < 0) {
					continue;
				}
				return false;
			}
			if (o.base !== "x29") continue;
			if (o.writeback !== undefined || o.offset?.kind !== "imm") return false;
			const lo = Number(o.offset.value);
			if (lo + access_bytes(instr) <= k || k + 8 <= lo) continue;
			const v = instr.operands[0];
			if (instr.op !== "str" || lo !== k || v?.kind !== "reg") return false;
			if (v.name === "xzr") continue;
			if (!/^x\d+$/.test(v.name)) return false;
			const def = straight_def(parsed, lines, i, from - 1, v.name);
			if (!def) return false;
			const loads = /^ld(?:r|ur)$/.test(def.op);
			const imm =
				/^mov[zkn]?$/.test(def.op) && def.operands.length >= 2 && def.operands[1].kind === "imm";
			if (!loads && !imm) return false;
		}
	}
	return true;
}

/** The late round's aliasing gate: every store in the cycle that is not a
 *  `[x29, #imm]` store (those are priced by cycle_frame_writes) or a push
 *  goes through a base register loaded, on the cycle's straight line, from
 *  a frame slot that never holds a frame address — a heap pointer such as
 *  a Buffer's `data`, which cannot point into this frame (MEMORY.md,
 *  "Borrow Lifetimes": no reference to a local is ever stored into
 *  longer-lived memory). Such a store cannot write a frame slot, so the
 *  slots the cycle only reads stay invariant even when their struct's
 *  address escaped. */
function late_stores_private(
	parsed: (AsmInstruction | null)[],
	lines: string[],
	head: number,
	end: number,
	from: number,
	to: number,
): boolean {
	for (let j = head + 1; j < end; j++) {
		const instr = parsed[j];
		if (!instr) continue;
		// LSE atomics write memory too.
		if (ATOMIC_RMW_RE.test(instr.op)) return false;
		if (!instr.op.startsWith("st")) continue;
		for (const o of instr.operands) {
			if (o.kind !== "mem" || o.base === "x29") continue;
			if (o.base === "sp") {
				if (o.writeback !== undefined && o.offset?.kind === "imm" && Number(o.offset.value) < 0) {
					continue;
				}
				return false;
			}
			const def = straight_def(parsed, lines, j, head, o.base);
			if (!def || def.op !== "ldr") return false;
			const d = def.operands[0];
			const m = def.operands[1];
			if (d?.kind !== "reg" || !/^x\d+$/.test(d.name)) return false;
			if (m?.kind !== "mem" || m.base !== "x29" || m.writeback !== undefined) return false;
			if (m.offset?.kind !== "imm") return false;
			if (!slot_never_holds_frame(parsed, lines, from, to, Number(m.offset.value))) return false;
		}
	}
	return true;
}

export function promote_loop_slots(code: string): string {
	return join_lines(promote_loop_slots_lines(split_lines(code)));
}

/** promote_loop_slots over lines: returns `input` itself when nothing changed. */
export function promote_loop_slots_lines(input: string[]): string[] {
	return promote_loop_slots_impl(input, false);
}

/**
 * The late round (after the address fold, before loop rotation): the
 * inlined accessors' `add x0, x29, #8` + `ldr x0, [x0, #16]` receiver
 * derivations are plain `ldr x0, [x29, #24]` slot reads by then, so a
 * local Buffer's `cap`/`data` fields read in a call-free loop (nsieve's
 * crossing-off loop) hoist into registers. Only read-only slots promote
 * here, and only when late_stores_private proves the cycle's stores
 * cannot reach the frame: the struct's address escaped (its alloc /
 * destroy take `&flags`), which the per-offset escape check does not see
 * for fields past the base.
 */
export function promote_loop_slots_late_lines(input: string[]): string[] {
	return promote_loop_slots_impl(input, true);
}

function promote_loop_slots_impl(input: string[], late: boolean): string[] {
	if (!loop_promote_on) return input;
	const lines = input.slice();

	const parsed: (AsmInstruction | null)[] = [];
	const labels = new Map<string, number>();
	const jumps: { from: number; target: string; cond: boolean }[] = [];
	// Slot facts are per FUNCTION (`chunk:off` keys): frame offsets are
	// function-local, so another function's `ldp x0, x1, [x29, #0]` says
	// nothing about this one's slot #0.
	const chunk_of = new Int32Array(lines.length);
	const chunks = function_chunk_bounds(lines);
	{
		let c = 0;
		for (const [a, b] of chunks) {
			for (let k = a; k < b; k++) chunk_of[k] = c;
			c++;
		}
	}
	const key = (line: number, off: string): string => `${chunk_of[line]}:${off}`;
	/** Slots whose address escapes (`add xK, x29, #off`): never promoted. */
	const escaped_slots = new Set<string>();
	/** Slots with any access the renamer cannot handle (sub-width, pair). */
	const dirty_slots = new Set<string>();
	/** x29-relative accesses by offset inside the whole file, per line. */
	const slot_ops: { off: string; read: boolean; line: number }[] = [];
	/** Every `[x29, …]` access per function chunk (the int32 slot model). */
	const frame_accesses = new Map<number, FrameAccess[]>();
	/** Escaped frame offsets per chunk (as numbers, for range checks). */
	const escaped_offsets = new Map<number, number[]>();

	const label_pos = new Map<string, number>();
	for (let i = 0; i < lines.length; i++) {
		const lbl = label_of(lines[i]);
		if (lbl && !label_pos.has(lbl)) label_pos.set(lbl, i);
	}

	for (let i = 0; i < lines.length; i++) {
		const text = lines[i];
		const trimmed = text.trim();
		const lbl = label_of(text);
		if (lbl) {
			labels.set(lbl, i);
			parsed.push(null);
			continue;
		}
		if (!trimmed || trimmed.startsWith("//") || trimmed.startsWith(".") || is_alias_line(trimmed)) {
			parsed.push(null);
			continue;
		}
		const instr = parse_asm_instruction(text, i + 1);
		parsed.push(instr);
		if (!instr) continue;
		const op = instr.op;
		if (
			op === "b" ||
			is_cond_branch(instr.op) ||
			op === "cbz" ||
			op === "cbnz" ||
			op === "tbz" ||
			op === "tbnz"
		) {
			const target = instr.operands.find((o) => o.kind === "label");
			if (target) {
				jumps.push({ from: i, target: (target as { name: string }).name, cond: op !== "b" });
			}
		}
		if (op === "add" || op === "adds" || op === "sub" || op === "subs") {
			// An x29-derived address escape: the slot may be reached through
			// the register (phase-2's normalize idiom, ref/sret marshalling).
			// These use REGISTER operands, not mem syntax.
			if (
				instr.operands.length === 3 &&
				instr.operands[0].kind === "reg" &&
				instr.operands[1].kind === "reg" &&
				instr.operands[1].name === "x29" &&
				instr.operands[2].kind === "imm" &&
				!address_dies_unread(lines, i, instr.operands[0].name, label_pos)
			) {
				escaped_slots.add(key(i, instr.operands[2].value.toString()));
				const list = escaped_offsets.get(chunk_of[i]);
				const at = Number(instr.operands[2].value);
				if (list) list.push(at);
				else escaped_offsets.set(chunk_of[i], [at]);
			}
		}
		// A frame address formed from a register (`add xD, x29, xR` — the
		// large-frame pair shim) escapes the staged offset, or an unknown one.
		if (
			(op === "add" || op === "sub") &&
			instr.operands.length === 3 &&
			instr.operands[1].kind === "reg" &&
			instr.operands[1].name === "x29" &&
			instr.operands[2].kind === "reg"
		) {
			const at = op === "add" ? staged_offset(lines, i, instr.operands[2].name) : null;
			const list = escaped_offsets.get(chunk_of[i]);
			const e = at ?? -1;
			if (list) list.push(e);
			else escaped_offsets.set(chunk_of[i], [e]);
			if (at === null) {
				const accs = frame_accesses.get(chunk_of[i]);
				const unknown: FrameAccess = { line: i, lo: null, hi: 0, shape: null, read: true };
				if (accs) accs.push(unknown);
				else frame_accesses.set(chunk_of[i], [unknown]);
			}
		}
		for (const o of instr.operands) {
			if (o.kind !== "mem" || o.base !== "x29") continue;
			const fixed =
				o.writeback === undefined && (o.offset === undefined || o.offset.kind === "imm");
			let lo = fixed ? (o.offset?.kind === "imm" ? Number(o.offset.value) : 0) : null;
			if (
				o.writeback === undefined &&
				o.offset?.kind === "reg" &&
				!o.scale &&
				text.includes(`[x29, ${o.offset.name}]`)
			) {
				lo = staged_offset(lines, i, o.offset.name);
			}
			const acc: FrameAccess = {
				line: i,
				lo,
				hi: lo === null ? 0 : lo + frame_access_bytes(instr),
				shape: fixed ? word_shape(instr) : null,
				read: op.startsWith("ld"),
			};
			const list = frame_accesses.get(chunk_of[i]);
			if (list) list.push(acc);
			else frame_accesses.set(chunk_of[i], [acc]);
		}
		if (op === "ldr" || op === "str") {
			const m = mem_slot(instr);
			if (m && m.base === "x29") {
				if (
					RENAME_FORMS.has(op) &&
					instr.operands[0].kind === "reg" &&
					instr.operands[0].name.startsWith("x") &&
					(op === "str" ? true : instr.operands[0].width === 64)
				) {
					slot_ops.push({ off: m.off, read: op === "ldr", line: i });
				} else {
					dirty_slots.add(key(i, m.off));
				}
			}
		} else {
			const m = mem_slot(instr);
			if (m && m.base === "x29") dirty_slots.add(key(i, m.off));
		}
	}

	/** Cycles: header label → matching unconditional back-edge. The
	 *  back-edge may sit past intermediate labels (`.while_update_N:`) —
	 *  the cycle is the whole range. Innermost-first: a cycle whose range
	 *  overlaps an already-promoted (owned) range is skipped. */
	const out = lines.slice();
	const owned = new Set<number>();
	const cycles: { head: string; headIdx: number; end: number }[] = [];
	// Jump indexes (built once; the per-cycle checks below used to rescan
	// every jump/slot access in the program for every cycle):
	// - by target name, in jumps order;
	// - by resolved target line (`labels`' index), sorted, for range scans;
	// - slot reads in line order, for the read-outside test.
	const jumps_to = new Map<string, { from: number; target: string; cond: boolean }[]>();
	const jumps_by_at: { from: number; at: number }[] = [];
	for (const jp of jumps) {
		const list = jumps_to.get(jp.target);
		if (list) list.push(jp);
		else jumps_to.set(jp.target, [jp]);
		const at = labels.get(jp.target);
		if (at !== undefined) jumps_by_at.push({ from: jp.from, at });
	}
	jumps_by_at.sort((a, b) => a.at - b.at);
	const slot_reads = slot_ops.filter((op) => op.read);
	const total_reads = new Map<string, number>();
	for (const op of slot_reads) {
		const k = key(op.line, op.off);
		total_reads.set(k, (total_reads.get(k) ?? 0) + 1);
	}
	const lower_bound = <T>(arr: T[], key: (x: T) => number, v: number): number => {
		let lo = 0;
		let hi = arr.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (key(arr[mid]) < v) lo = mid + 1;
			else hi = mid;
		}
		return lo;
	};
	for (const [head, headIdx] of labels) {
		for (const jp of jumps_to.get(head) ?? []) {
			if (jp.cond || jp.from <= headIdx) continue;
			cycles.push({ head, headIdx, end: jp.from });
			break;
		}
	}
	cycles.sort((a, b) => a.end - a.headIdx - (b.end - b.headIdx));

	for (const { head, headIdx, end } of cycles) {
		// No calls inside (they clobber the promotion registers), no ret,
		// and no overlap with an already-promoted inner cycle.
		let eligible = true;
		for (let j = headIdx; j <= end; j++) {
			if (owned.has(j)) eligible = false;
			const instr = parsed[j];
			if (
				instr &&
				(instr.op === "bl" || instr.op === "blr" || instr.op === "svc" || instr.op === "ret")
			)
				eligible = false;
		}
		if (!eligible) continue;

		// Provenance: every jump to the header must come from inside, and
		// no jump from outside may land on an inner label (that entry would
		// skip the entry load). An indirect branch could go anywhere.
		let header_ok = true;
		for (const jp of jumps_to.get(head) ?? []) {
			if (!(jp.from > headIdx && jp.from <= end)) header_ok = false;
		}
		for (
			let k = lower_bound(jumps_by_at, (x) => x.at, headIdx + 1);
			k < jumps_by_at.length && jumps_by_at[k].at <= end;
			k++
		) {
			const jp = jumps_by_at[k];
			if (!(jp.from > headIdx && jp.from <= end)) header_ok = false;
		}
		for (let j = headIdx + 1; j < end && header_ok; j++) {
			if (parsed[j]?.op === "br") header_ok = false;
		}
		if (!header_ok) continue;

		// Exit targets: every jump (conditional, or an unconditional `b`
		// other than the back-edge — a `break` past the loop) from inside
		// the cycle to a label outside it. Each gets the sync stores.
		const exits = new Map<string, number>();
		for (let j = headIdx + 1; j < end; j++) {
			const instr = parsed[j];
			if (!instr) continue;
			if (
				instr.op === "b" ||
				is_cond_branch(instr.op) ||
				instr.op === "cbz" ||
				instr.op === "cbnz" ||
				instr.op === "tbz" ||
				instr.op === "tbnz"
			) {
				const target = instr.operands.find((o) => o.kind === "label");
				const name = target ? (target as { name: string }).name : undefined;
				if (name && labels.has(name) && (labels.get(name)! < headIdx || labels.get(name)! > end)) {
					exits.set(name, labels.get(name)!);
				}
			}
		}
		if (exits.size === 0) continue;
		// Sync-safe exits: a sync store after an exit label runs on EVERY
		// path into that label, so each one must come from inside this
		// cycle — every jump to it, and its fall-through predecessor (the
		// back-edge, or an unconditional transfer that cannot fall in).
		// Otherwise a path that never ran the loop would store an
		// uninitialized register into the slot.
		let exits_sync_safe = true;
		for (const [exit_label, exit_idx] of exits) {
			for (const jp of jumps_to.get(exit_label) ?? []) {
				if (!(jp.from > headIdx && jp.from <= end)) exits_sync_safe = false;
			}
			let k = exit_idx - 1;
			while (k >= 0 && !parsed[k] && !label_of(lines[k])) k--;
			const prev = k >= 0 ? parsed[k] : null;
			const no_fallthrough =
				k === end || (prev !== null && (prev.op === "b" || prev.op === "ret" || prev.op === "br"));
			if (!no_fallthrough) exits_sync_safe = false;
		}
		/** Slot offsets read anywhere outside this cycle: a carry whose slot
		 *  is never read outside needs no sync at all. */
		const read_outside = new Set<string>();
		{
			const inside = new Map<string, number>();
			for (
				let k = lower_bound(slot_reads, (x) => x.line, headIdx);
				k < slot_reads.length && slot_reads[k].line <= end;
				k++
			) {
				const off = slot_reads[k].off;
				inside.set(off, (inside.get(off) ?? 0) + 1);
			}
			const prefix = `${chunk_of[headIdx]}:`;
			for (const [k, n] of total_reads) {
				if (!k.startsWith(prefix)) continue;
				const off = k.slice(prefix.length);
				if (n > (inside.get(off) ?? 0)) read_outside.add(off);
			}
		}
		// Candidate slots: 64-bit ldr AND str on the same offset, no dirty
		// history anywhere in the function.
		const dirty = (off: string): boolean =>
			dirty_slots.has(key(headIdx, off)) || escaped_slots.has(key(headIdx, off));
		const reads = new Set<string>();
		const writes = new Set<string>();
		for (let j = headIdx + 1; j < end; j++) {
			const instr = parsed[j];
			if (!instr) continue;
			const m = mem_slot(instr);
			if (!m || m.base !== "x29") continue;
			if (instr.op === "ldr") reads.add(m.off);
			if (instr.op === "str") writes.add(m.off);
		}
		// The late round promotes read-only slots only, behind its store gate.
		if (late) {
			const [from, to] = chunks[chunk_of[headIdx]] ?? [0, 0];
			if (!late_stores_private(parsed, lines, headIdx, end, from, to)) continue;
		}
		const candidates: string[] = [];
		for (const off of late ? [] : writes) {
			if (!reads.has(off)) continue;
			if (dirty(off)) continue;
			// A carry read after the loop needs its sync stores, which every
			// exit must be safe for.
			if (read_outside.has(off) && !exits_sync_safe) continue;
			candidates.push(off);
		}
		// Read-only candidates (ASM_PLAN_6 tranche 1): slots the cycle only
		// READS — the hoisted invariant index bases (`_vn` temps). The
		// entry load makes the promotion register the live copy and NO
		// sync store is needed: the cycle never writes the slot, so memory
		// stays authoritative for every access outside the cycle. (The one
		// staleness hazard — an enclosing cycle promoting the same slot as
		// a write-carry and updating only its register — cannot occur: the
		// overlap guard skips any cycle containing an already-promoted
		// inner one, so an outer write-promotion around this cycle never
		// exists.)
		//
		// A read-only slot that is only "dirty" because of its access SHAPE
		// elsewhere in the function (the fat-string pair's `ldp x0, x1,
		// [x29, #0]` around a call) still promotes when the cycle itself
		// leaves its bytes alone: no in-cycle write overlaps them, and every
		// in-cycle access to the slot is a renamable 64-bit `ldr x`. Memory
		// stays authoritative outside the cycle, so outside shapes are
		// irrelevant. An escaped address still refuses (a store through the
		// register could write it).
		const cycle_writes = cycle_frame_writes(parsed, headIdx, end);
		const readonly_candidates: string[] = [];
		for (const off of reads) {
			if (writes.has(off)) continue;
			if (escaped_slots.has(key(headIdx, off))) continue;
			if (late) {
				// Every in-cycle frame store is priced, not just those of
				// slots with an odd access shape elsewhere.
				if (cycle_writes === null) continue;
				const lo = Number(off);
				if (cycle_writes.some(([a, b]) => a < lo + 8 && lo < b)) continue;
				if (!only_plain_x_loads(parsed, headIdx, end, off)) continue;
			} else if (dirty_slots.has(key(headIdx, off))) {
				if (cycle_writes === null) continue;
				const lo = Number(off);
				if (cycle_writes.some(([a, b]) => a < lo + 8 && lo < b)) continue;
				if (!only_plain_x_loads(parsed, headIdx, end, off)) continue;
			}
			readonly_candidates.push(off);
		}

		// int32 slots (`str w` / `ldrsw x` / `ldr w` — the sub-word locals,
		// params and `_param_N` argument temps). The promotion register
		// holds the slot's value sign-extended: a store becomes `sxtw R,
		// wS`, an `ldrsw xD` reads `mov xD, R`, an `ldr wD` reads `mov wD,
		// wR` (both exactly what the load would extend), the entry load is
		// `ldrsw R`, and a sync store writes `str wR` — the same four bytes
		// the cycle's last store wrote.
		// - Write carries: every access in the FUNCTION overlapping the
		//   slot's four bytes is one of those shapes at exactly this
		//   offset, the function has no unknown-offset frame access, and
		//   no address escape lands in the slot.
		// - Read-only: the cycle's accesses overlapping the slot are loads
		//   of those shapes at this offset, and no in-cycle store can
		//   reach it (cycle_frame_writes), as for the 64-bit read-only
		//   slots; memory stays authoritative outside the cycle.
		const word_candidates: string[] = [];
		const word_readonly: string[] = [];
		const word_read_outside = new Set<string>();
		{
			const chunk = chunk_of[headIdx];
			const accs = frame_accesses.get(chunk) ?? [];
			const escapes = escaped_offsets.get(chunk) ?? [];
			const unknown_offset = accs.some((a) => a.lo === null);
			const in_cycle = (a: FrameAccess): boolean => a.line > headIdx && a.line < end;
			const offs = new Set<number>();
			for (const a of accs) {
				if (in_cycle(a) && a.lo !== null && a.shape !== null) offs.add(a.lo);
			}
			for (const k of offs) {
				const off = String(k);
				if (candidates.includes(off) || readonly_candidates.includes(off)) continue;
				if (escapes.some((e) => e >= k && e < k + 4)) continue;
				const overlaps = accs.filter((a) => a.lo !== null && a.lo < k + 4 && k < a.hi);
				const cyc = overlaps.filter(in_cycle);
				if (!cyc.every((a) => a.lo === k && a.shape !== null)) continue;
				const stores = cyc.some((a) => a.shape === "store");
				const loads = cyc.some((a) => a.shape === "sload" || a.shape === "zload");
				if (!loads) continue;
				if (stores) {
					if (late) continue;
					if (unknown_offset) continue;
					if (!overlaps.every((a) => a.lo === k && a.shape !== null)) continue;
					const outside_read = overlaps.some((a) => !in_cycle(a) && a.read);
					if (outside_read && !exits_sync_safe) continue;
					if (outside_read) word_read_outside.add(off);
					word_candidates.push(off);
				} else {
					if (cycle_writes === null) continue;
					if (cycle_writes.some(([a, b]) => a < k + 4 && k < b)) continue;
					word_readonly.push(off);
				}
			}
		}

		// Promotion registers: unused as any operand inside the cycle.
		// A `wN` operand occupies `xN`, so both names count as used.
		const cycle_regs = new Set<string>();
		const use = (name: string): void => {
			cycle_regs.add(name);
			if (/^w\d/.test(name)) cycle_regs.add(`x${name.slice(1)}`);
		};
		for (let j = headIdx + 1; j < end; j++) {
			const instr = parsed[j];
			if (!instr) continue;
			for (const o of instr.operands) {
				if (o.kind === "reg") use(o.name);
				else if (o.kind === "mem") {
					use(o.base);
					if (o.offset?.kind === "reg") use(o.offset.name);
				}
			}
		}
		const promo: string[] = [];
		for (const reg of PROMO_REGS) {
			if (!cycle_regs.has(reg)) promo.push(reg);
		}
		// More candidates than x16/x17 (or those taken by the cycle): any
		// caller-saved register the cycle never names and that is dead at its
		// header is free for the whole cycle (it is call-free), and the entry
		// load / exit syncs sit at the cycle's edges. Exact liveness of the
		// original text decides it.
		const wanted =
			candidates.length +
			readonly_candidates.length +
			word_candidates.length +
			word_readonly.length +
			2;
		if (promo.length < wanted) {
			const fa = analyze_function_at_lines(input, headIdx);
			const blk = fa ? fa.a.line_block[headIdx - fa.offset] : -1;
			if (fa && blk >= 0) {
				const live = fa.a.live_in[blk];
				for (const reg of EXTRA_PROMO_REGS) {
					if (promo.length >= wanted) break;
					if (cycle_regs.has(reg)) continue;
					if (xw_live(live, reg)) continue;
					promo.push(reg);
				}
			}
		}

		// Derivation candidates (ASM_PLAN_6 tranche 2): the Buffer
		// data-pointer pair `add xD, xB, #imm / ldr xD, [xD, #imm2]` — the
		// per-iteration receiver derivation. In a call-free cycle the
		// digits.data field cannot change (ensure/grow are calls; the
		// cycle's stores go through the POINTER to heap data, never to the
		// struct field), so the pair hoists like a read-only slot: entry
		// recomputes it into the promotion register, the in-cycle
		// definition disappears, and every later xD use renames. Requires
		// the pair to be the cycle's ONLY definition of xD, xB unwritten,
		// and no direct store to the [xB, #imm] field (aliasing guard).
		type Deriv = {
			first_idx: number;
			last_idx: number;
			xD: string;
			xB: string;
			imm: string;
			imm2: string;
		};
		const derivs: Deriv[] = [];
		for (let j = headIdx + 1; j < end - 1; j++) {
			// Two-line form: add xD, xB, #imm / ldr xD, [xD, #imm2].
			// Three-line form: mov xD, xB / add xD, xD, #imm / ldr xD,
			// [xD, #imm2] — the base register arrives through a staging
			// copy the hoist makes unnecessary (entry adds from xB
			// directly).
			const a = parsed[j];
			const l = parsed[j + 1];
			if (!a || !l) continue;
			if (a.op !== "add" || a.operands.length !== 3) continue;
			if (l.op !== "ldr" || l.operands.length !== 2) continue;
			if (a.operands[0].kind !== "reg" || a.operands[2].kind !== "imm") continue;
			const xD = (a.operands[0] as { name: string }).name;
			let xB = (a.operands[1] as { name?: string }).name ?? "";
			let first = j;
			if (xD === xB) {
				if (j - 1 <= headIdx) continue;
				const cp = parsed[j - 1];
				if (!cp || cp.op !== "mov" || cp.operands.length !== 2) continue;
				if (cp.operands[0].kind !== "reg" || cp.operands[1].kind !== "reg") continue;
				if ((cp.operands[0] as { name: string }).name !== xD) continue;
				xB = (cp.operands[1] as { name: string }).name;
				if (xB === xD) continue;
				first = j - 1;
			}
			// A frame-derived pair reads THROUGH a stack slot (`[x29+off]`
			// then dereference) — the slot is a mutable variable the cycle
			// may advance (the for-of element pointer). Only register-born
			// struct fields (params/locals in callee-saved registers) are
			// invariant.
			if (xB === "x29" || xB === "sp") continue;
			if (xD !== (l.operands[0] as { name?: string }).name) continue;
			const lm = l.operands[1];
			if (
				lm.kind !== "mem" ||
				lm.base !== xD ||
				lm.writeback !== undefined ||
				lm.offset?.kind !== "imm"
			)
				continue;
			// Local shape gate: a use of xD BEFORE the sequence means xD
			// carried an earlier value here — refuse. (The cycle may hold
			// SEVERAL occurrences of the same derivation — one per accessor
			// access; grouping and the cycle-wide gates happen below.)
			let dominated = true;
			for (let k = headIdx + 1; k < first; k++) {
				const c = parsed[k];
				if (!c) continue;
				for (const o of c.operands) {
					const reads_xD =
						(o.kind === "reg" && o.name === xD) ||
						(o.kind === "mem" &&
							(o.base === xD || (o.offset?.kind === "reg" && o.offset.name === xD)));
					if (reads_xD) dominated = false;
				}
			}
			if (!dominated) continue;
			derivs.push({
				first_idx: first,
				last_idx: j + 1,
				xD,
				xB,
				imm: String((a.operands[2] as { value: number | bigint }).value),
				imm2: String(lm.offset.value),
			});
		}
		// Group identical sequences (same xD/xB/imm/imm2 — one derivation
		// per accessor access). A group hoists when its members are the
		// cycle's ONLY definitions of xD, xB is unwritten outside them,
		// and no escape/field-store of the base struct exists outside
		// them.
		const deriv_groups: Deriv[][] = [];
		if (!late) {
			const groups = new Map<string, Deriv[]>();
			for (const d of derivs) {
				const key = `${d.xD}|${d.xB}|${d.imm}|${d.imm2}`;
				const g = groups.get(key);
				if (g) g.push(d);
				else groups.set(key, [d]);
			}
			for (const [, members] of groups) {
				const { xD, xB, imm } = members[0];
				const member_lines = new Set<number>();
				let defs = 0;
				for (const m of members) {
					for (let k = m.first_idx; k <= m.last_idx; k++) {
						member_lines.add(k);
						const c = parsed[k];
						if (!c) continue;
						const dest = c.operands[0];
						if (dest && dest.kind === "reg" && dest.name === xD) defs++;
					}
				}
				let ok = true;
				for (let k = headIdx + 1; k < end; k++) {
					if (member_lines.has(k)) continue;
					const c = parsed[k];
					if (!c) continue;
					const dest = c.operands[0];
					const dest_reg = dest && dest.kind === "reg" ? dest.name : "";
					if (dest_reg === xB || dest_reg === xD) {
						ok = false;
						break;
					}
					if (c.op === "add" || c.op === "adds") {
						if (
							c.operands.length === 3 &&
							c.operands[1].kind === "reg" &&
							c.operands[1].name === xB &&
							c.operands[2].kind === "imm"
						) {
							// An address escape of the base struct — its fields
							// are reachable through the derived register; refuse.
							ok = false;
							break;
						}
					}
					if (c.op === "str") {
						for (const o of c.operands) {
							if (
								o.kind === "mem" &&
								o.base === xB &&
								o.offset?.kind === "imm" &&
								o.offset.value.toString() === imm
							) {
								ok = false;
							}
						}
					}
				}
				if (ok) deriv_groups.push(members);
			}
		}

		// Write-slot carries take the promotion registers first (their
		// sync stores are the existing behavior); derivations next (2
		// instructions per iteration); read-only slots get the remainder
		// (no sync).
		const renames: { off: string; reg: string; sync: boolean; word?: boolean }[] = [];
		let promo_idx = 0;
		for (const off of candidates) {
			if (promo_idx >= promo.length) break;
			renames.push({ off, reg: promo[promo_idx++], sync: read_outside.has(off) });
		}
		for (const off of word_candidates) {
			if (promo_idx >= promo.length) break;
			renames.push({ off, reg: promo[promo_idx++], sync: word_read_outside.has(off), word: true });
		}
		const deriv_renames: { members: Deriv[]; reg: string }[] = [];
		for (const members of deriv_groups) {
			if (promo_idx >= promo.length) break;
			deriv_renames.push({ members, reg: promo[promo_idx++] });
		}
		for (const off of readonly_candidates) {
			if (promo_idx >= promo.length) break;
			renames.push({ off, reg: promo[promo_idx++], sync: false });
		}
		for (const off of word_readonly) {
			if (promo_idx >= promo.length) break;
			renames.push({ off, reg: promo[promo_idx++], sync: false, word: true });
		}
		if (renames.length === 0 && deriv_renames.length === 0) continue;
		for (let j = headIdx; j <= end; j++) owned.add(j);

		// Rename inside the cycle. Track per-slot promotions for syncs.
		for (let j = headIdx + 1; j < end; j++) {
			const instr = parsed[j];
			if (!instr) continue;
			if (instr.op !== "ldr" && instr.op !== "str" && instr.op !== "ldrsw") continue;
			const m = mem_slot(instr);
			if (!m || m.base !== "x29") continue;
			const rn = renames.find((r) => r.off === m.off);
			if (!rn) continue;
			const dst = instr.operands[0];
			if (dst.kind !== "reg") continue;
			const indent = lines[j].match(/^\s*/)?.[0] ?? "";
			if (rn.word) {
				const shape = word_shape(instr);
				const w = `w${rn.reg.slice(1)}`;
				out[j] =
					shape === "store"
						? dst.name === "wzr"
							? `${indent}mov ${rn.reg}, #0`
							: `${indent}sxtw ${rn.reg}, ${dst.name}`
						: shape === "sload"
							? `${indent}mov ${dst.name}, ${rn.reg}`
							: `${indent}mov ${dst.name}, ${w}`;
				parsed[j] = parse_asm_instruction(out[j], j + 1);
				continue;
			}
			if (instr.op === "ldrsw") continue;
			out[j] =
				instr.op === "ldr"
					? `${indent}mov ${dst.name}, ${rn.reg}`
					: `${indent}mov ${rn.reg}, ${dst.name}`;
			// The carry-increment fold below pattern-matches the RENAMED
			// sequence — keep the parse in sync.
			parsed[j] = parse_asm_instruction(out[j], j + 1);
		}

		// Derivation renames: the sequence's lines become empty and every
		// remaining xD use in the cycle renames to the promotion register.
		// The rename is a whole-word text substitution on the line (out[]
		// is authoritative for unrenamed lines); parses are refreshed so
		// the carry-increment fold below sees the final text.
		for (const dr of deriv_renames) {
			const lines_of = new Set<number>();
			for (const m of dr.members) {
				for (let k = m.first_idx; k <= m.last_idx; k++) lines_of.add(k);
			}
			for (const k of lines_of) {
				out[k] = "";
				parsed[k] = null;
			}
			const word = new RegExp(`\\b${dr.members[0].xD}\\b`, "g");
			for (let j = headIdx + 1; j < end; j++) {
				if (lines_of.has(j)) continue;
				if (!out[j] || !out[j].includes(dr.members[0].xD)) continue;
				out[j] = out[j].replace(word, dr.reg);
				parsed[j] = parse_asm_instruction(out[j], j + 1);
			}
		}

		// Entry load before the header label (fall-through only) — all
		// renames' loads accumulate (a loop overwriting the line would
		// drop every load but the last, leaving the other registers
		// uninitialized). Derivation pairs re-emit their two-instruction
		// computation.
		const slot_entry = renames.map((rn) =>
			rn.word ? `ldrsw ${rn.reg}, [x29, #${rn.off}]` : `ldr ${rn.reg}, [x29, #${rn.off}]`,
		);
		const deriv_entry = deriv_renames.map(
			(dr) =>
				`add ${dr.reg}, ${dr.members[0].xB}, #${dr.members[0].imm}\nldr ${dr.reg}, [${dr.reg}, #${dr.members[0].imm2}]`,
		);
		const entry_loads = [...slot_entry, ...deriv_entry].join("\n");
		if (entry_loads.length > 0) out[headIdx] = `${entry_loads}\n${lines[headIdx]}`;
		// Sync stores after each exit label — write-slot carries only.
		const synced = renames.filter((rn) => rn.sync);
		for (const [, exit_idx] of [...exits.entries()].sort((a, b) => b[1] - a[1])) {
			const stores = synced
				.map((rn) =>
					rn.word
						? `str w${rn.reg.slice(1)}, [x29, #${rn.off}]`
						: `str ${rn.reg}, [x29, #${rn.off}]`,
				)
				.join("\n");
			out[exit_idx] = `${lines[exit_idx]}\n${stores}`;
		}

		// The carry-increment collapse: `cset xT, cc` … `add xA, xA, xT`
		// … `mov xH, xA`  ⇒  `cinc xH, xH, cc`, where xH is a promotion
		// register of this loop. The add may sit a few harmless
		// (non-flag-writing, unrelated-register) instructions after the
		// cset; the home's update may sit a few after the add. Removing
		// the cset is safe because nothing between it and the cinc writes
		// flags; removing the add is safe because xT's only reader was
		// the add and xA's only readers were the add and the home update.
		const is_harmless = (instr: AsmInstruction): boolean => {
			if (!instr) return false;
			if (
				instr.op === "b" ||
				instr.op.startsWith("b") ||
				instr.op === "bl" ||
				instr.op === "blr" ||
				instr.op === "br" ||
				instr.op === "ret" ||
				instr.op === "svc"
			)
				return false;
			if (instr.setsFlags) return false;
			if (instr.readsFlags) return false;
			for (const o of instr.operands) {
				if (o.kind === "reg" && (o.name === xT_local || o.name === xA_local || o.name === xH_local))
					return false;
			}
			return true;
		};
		let xT_local = "";
		let xA_local = "";
		let xH_local = "";
		for (let j = headIdx + 1; j < end; j++) {
			const a = parsed[j];
			if (!a || a.op !== "cset" || a.operands.length !== 2) continue;
			if (a.operands[0].kind !== "reg" || a.operands[1].kind !== "cond") continue;
			xT_local = (a.operands[0] as { name: string }).name;
			xA_local = "";
			xH_local = "";
			const cc = (a.operands[1] as { code: string }).code;
			// Find the add within a small window.
			let add_idx = -1;
			let xA = "";
			for (let k = j + 1; k < Math.min(j + 7, end); k++) {
				const c = parsed[k];
				if (!c) {
					if (lines[k].trim().endsWith(":")) break;
					continue;
				}
				// The consumer add reads xT — match it BEFORE the harm
				// check (it is the one instruction allowed to touch xT).
				if (
					c.op === "add" &&
					c.operands.length === 3 &&
					c.operands[0].kind === "reg" &&
					c.operands[1].kind === "reg" &&
					c.operands[2].kind === "reg" &&
					(c.operands[0] as { name: string }).name === (c.operands[1] as { name: string }).name &&
					(c.operands[2] as { name: string }).name === xT_local
				) {
					add_idx = k;
					xA = (c.operands[0] as { name: string }).name;
					break;
				}
				if (!is_harmless(c)) break;
			}
			if (add_idx < 0) continue;
			// Find the home update: mov xH, xA with xH a promotion register.
			let home_idx = -1;
			let xH = "";
			for (let k = add_idx + 1; k < Math.min(add_idx + 16, end + 1); k++) {
				const d = parsed[k];
				if (!d) {
					if (lines[k].trim().endsWith(":")) break;
					continue;
				}
				// The home update reads xA — match it BEFORE the harm
				// check (it is the one instruction allowed to touch xA).
				if (
					d.op === "mov" &&
					d.operands.length === 2 &&
					d.operands[0].kind === "reg" &&
					d.operands[1].kind === "reg" &&
					(d.operands[1] as { name: string }).name === xA
				) {
					const cand = (d.operands[0] as { name: string }).name;
					if (renames.some((r) => r.reg === cand && !r.word)) {
						home_idx = k;
						xH = cand;
						break;
					}
					// A non-home write of xA kills the add's value.
					break;
				}
				if (!is_harmless(d)) break;
			}
			if (home_idx < 0) continue;
			const indent = lines[j].match(/^\s*/)?.[0] ?? "";
			out[j] = `${indent}cinc ${xH}, ${xH}, ${cc}`;
			out[add_idx] = "";
			out[home_idx] = "";
		}
	}

	return out;
}

/** Conditional branches in both spellings the backend emits: `b.hs` and
 *  the ARM32-style alias `bhs` (raw library blocks use both). */
function is_cond_branch(op: string): boolean {
	return (
		op.startsWith("b.") ||
		(op.length > 1 &&
			op[0] === "b" &&
			op !== "b" &&
			op !== "bl" &&
			op !== "blr" &&
			op !== "br" &&
			is_cond(op.slice(1)))
	);
}
