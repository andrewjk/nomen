import { join_lines, split_lines } from "../build_common/asm_lines.ts";
import { local_slots, unreachable_slots } from "./asm_call_slot_regs.ts";
import { analyze_cfg, function_chunk_bounds } from "./asm_cycle_dead_moves.ts";
import { defs_mask, MASK_WORDS, type RegMask, transfer_mask, xw_live } from "./asm_liveness.ts";

/**
 * Frame slots in scratch registers over call-free live ranges.
 *
 * keep_leaf_slots_in_registers needs a caller-saved register the whole
 * function never names, and keep_call_slots_in_registers pays a
 * callee-saved save/restore that only a loop earns back. A large inlined
 * body names every scratch register somewhere, yet its spilled locals live
 * only briefly — LRU.put's inlined `unlink` spills `p` and `n` and reloads
 * them a few instructions later:
 *
 *     str x0, [x29, #80]          ; p
 *     ...
 *     ldr x1, [x29, #80]
 *
 * A slot is a register in all but name. Its live range — every
 * instruction after which some load of it can still run — is what a
 * register needs to hold; a caller-saved register that is dead and never
 * written anywhere on that range can carry it:
 *
 * - every access to the slot is a whole 64-bit `str xA|xzr` / `ldr xD`
 *   (local_slots) and the slot is reachable only as `[x29, #k]`
 *   (unreachable_slots);
 * - the slot is never read before a store on any path (not live at
 *   entry);
 * - no call (`bl`/`blr`/`svc`) and no unparsed line sits on the range;
 * - each live store becomes `mov R, xA`, each load `mov xD, R`, and a
 *   store nothing reads is deleted (R may be live there).
 *
 * The copy coalescer, running after, folds the moves into their uses.
 * Kill-switch: `set_slot_scratch_enabled(false)`.
 */

let slot_scratch_on = true;

export function set_slot_scratch_enabled(enabled: boolean): void {
	slot_scratch_on = enabled;
}

// Plain scratch registers first; argument registers after (they are dead
// more often in the middle of a body than at its edges). x16/x17 stay out
// (linker veneers), x18 is the platform register.
const SCRATCH = [
	"x9",
	"x10",
	"x11",
	"x12",
	"x13",
	"x14",
	"x15",
	"x8",
	"x7",
	"x6",
	"x5",
	"x4",
	"x3",
	"x2",
	"x1",
	"x0",
];

const STR_RE = /^str (x\d+|xzr), \[x29, #(\d+)\]$/;
const LDR_RE = /^ldr (x\d+), \[x29, #(\d+)\]$/;

function rewrite_chunk(lines: string[]): boolean {
	let body = -1;
	for (let i = 0; i < lines.length && i < 40; i++) {
		if (lines[i].trim() === "mov x29, sp") {
			body = i + 1;
			break;
		}
	}
	if (body < 0) return false;
	const unreachable = unreachable_slots(lines, 0, body, lines.length);
	if (!unreachable) return false;
	const slots = local_slots(lines, body, lines.length).filter((s) => unreachable(s.off));
	if (slots.length === 0) return false;
	const a = analyze_cfg(lines.join("\n"));
	if (!a || a.blocks.length === 0 || a.lines.length !== lines.length) return false;

	// Register liveness after every instruction line.
	const reg_after: (RegMask | null)[] = Array.from({ length: lines.length }, () => null);
	for (let bi = 0; bi < a.blocks.length; bi++) {
		const blk = a.blocks[bi];
		const live = new Uint32Array(MASK_WORDS);
		for (const s of blk.succ) {
			const li = a.live_in[s];
			for (let w = 0; w < MASK_WORDS; w++) live[w] |= li[w];
		}
		for (let i = blk.end; i >= blk.start; i--) {
			if (a.kind[i] !== "instr") continue;
			reg_after[i] = live.slice();
			const p = a.parsed[i];
			if (p) transfer_mask(p, live);
			else live.fill(0xffffffff);
		}
	}

	// Occupied ranges per register (slots assigned earlier in this chunk).
	const taken = new Map<string, Set<number>>();
	let changed = false;
	for (const slot of slots) {
		const access = new Map<number, "ld" | "st">();
		for (const i of slot.lines) {
			const t = lines[i].trim();
			if (LDR_RE.test(t)) access.set(i, "ld");
			else if (STR_RE.test(t)) access.set(i, "st");
			else return changed;
		}
		// Slot liveness: block live-in fixpoint, then per-line live-after.
		const gen_kill = a.blocks.map((blk) => {
			// First access in the block decides: a load reads the incoming
			// value (gen), a store hides it (kill).
			for (let i = blk.start; i <= blk.end; i++) {
				const k = access.get(i);
				if (k) return k;
			}
			return null;
		});
		const live_in = a.blocks.map(() => false);
		let again = true;
		while (again) {
			again = false;
			for (let bi = a.blocks.length - 1; bi >= 0; bi--) {
				const gk = gen_kill[bi];
				const v = gk === "ld" || (gk === null && a.blocks[bi].succ.some((s) => live_in[s]));
				if (v !== live_in[bi]) {
					live_in[bi] = v;
					again = true;
				}
			}
		}
		if (live_in[0]) continue; // read before any store on some path
		const range: number[] = [];
		const dead_stores: number[] = [];
		let ok = true;
		for (let bi = 0; bi < a.blocks.length && ok; bi++) {
			const blk = a.blocks[bi];
			let live = blk.succ.some((s) => live_in[s]);
			for (let i = blk.end; i >= blk.start; i--) {
				if (a.kind[i] !== "instr") continue;
				const k = access.get(i);
				if (live) {
					range.push(i);
					const p = a.parsed[i];
					if (!p || p.op === "bl" || p.op === "blr" || p.op === "svc") {
						ok = false;
						break;
					}
				} else if (k === "st") {
					dead_stores.push(i);
				}
				if (k === "st") live = false;
				else if (k === "ld") live = true;
			}
		}
		if (!ok) continue;
		// Lines whose own effect must not clobber R: the range, minus the
		// stores (rewritten to define R) — a load's destination may be R
		// itself only when the slot dies there, which the range excludes.
		const reg = SCRATCH.find((r) => {
			const busy = taken.get(r);
			for (const i of range) {
				if (busy?.has(i)) return false;
				if (xw_live(reg_after[i]!, r)) return false;
				if (access.get(i) === "st") continue;
				const p = a.parsed[i]!;
				if (xw_live(defs_mask(p), r)) return false;
			}
			// A load reads R; R must not be redefined between it and the
			// store that feeds it — covered above (the load's predecessors
			// are on the range). Loads off the range (the slot's last
			// reads) are fine.
			return true;
		});
		if (!reg) continue;
		const set = taken.get(reg) ?? new Set<number>();
		for (const i of range) set.add(i);
		taken.set(reg, set);
		for (const [i, k] of access) {
			const t = lines[i].trim();
			if (k === "ld") {
				const m = LDR_RE.exec(t)!;
				lines[i] = `mov ${m[1]}, ${reg}`;
			} else if (!dead_stores.includes(i)) {
				const m = STR_RE.exec(t)!;
				lines[i] = m[1] === "xzr" ? `mov ${reg}, #0` : `mov ${reg}, ${m[1]}`;
			} else {
				lines[i] = "";
			}
		}
		changed = true;
	}
	return changed;
}

export function keep_slots_in_scratch(code: string): string {
	return join_lines(keep_slots_in_scratch_lines(split_lines(code)));
}

/** keep_slots_in_scratch over lines: returns `input` itself when nothing changed. */
export function keep_slots_in_scratch_lines(input: string[]): string[] {
	if (!slot_scratch_on) return input;
	let out: string[] | null = null;
	for (const [s, e] of function_chunk_bounds(input)) {
		const chunk = input.slice(s, e);
		if (!chunk.some((l) => l.includes("[x29, #"))) continue;
		if (rewrite_chunk(chunk)) {
			if (!out) out = input.slice();
			for (let i = s; i < e; i++) out[i] = chunk[i - s];
		}
	}
	return out ?? input;
}
