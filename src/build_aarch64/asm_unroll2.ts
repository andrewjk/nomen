/**
 * ×2 loop unrolling in validated cycles (ASM_PLAN_7 tranche 8). The
 * asm-loop-promote model already validates the cycle shape; this pass
 * duplicates its body so the per-iteration guard overhead amortizes:
 *
 *     .while_N:                 (preguard)  cmp j, bound ; b.cond exit
 *       cmp j, bound                .while_N:
 *       b.cond .end_while_N           BODY-1   (body + j += m)
 *       BODY                          cmp j, bound ; b.cond exit
 *       j += m                        BODY-2   (body + j += m)
 *       b .while_N                    b .while_N
 *       .end_while_N:
 *
 * Soundness model:
 *
 * - The header label MOVES below the pre-guard: entry falls through the
 *   pre-guard (trip 0 exits there; trip ≥ 1 falls into BODY-1), and the
 *   back-edge re-enters at BODY-1 — where the duplicate guard before
 *   BODY-2 already priced the exit. Every guard instance is the ORIGINAL
 *   guard text evaluated at the same sequential points as before: after
 *   0 increments (pre-guard) and after each single increment (mid-loop).
 *   Trip counts 0, 1, odd, and even all execute the same bodies with the
 *   same j values as the original, in the same order — both copies keep
 *   their own `j += m`, so j's final value is bit-identical for every
 *   trip count.
 * - The body is straight-line by validation: no calls, no indirect
 *   transfers, no jump-TARGETED label inside (an inner diamond would
 *   duplicate its labels and let copy-2 skip copy-1's increments). A
 *   second mid-body EXIT (conditional branch targeting outside) is fine —
 *   each copy exits on its own condition, truncating the iteration
 *   sequence exactly as the original did. Untargeted markers
 *   (`.while_update_N:`, unreferenced numeric labels) are dropped from
 *   the duplicate — duplicate label definitions are assembler errors,
 *   and a marker positions nothing.
 * - The duplicate guard's flags come from its own adjacent cmp (labels
 *   reset known flags; the lift re-validates the whole text, and any
 *   validation failure reverts the candidate).
 *
 * Runs AFTER pointer-walk strength reduction, so both copies carry every
 * earlier transform. Kill-switch: `set_loop2_unroll_enabled(false)`
 * returns the text unchanged (byte-identical off arm).
 */

import { join_lines, split_lines } from "../build_common/asm_lines.ts";
import { is_panic_stub } from "./asm_classify.ts";
import { build_tables } from "./asm_remat.ts";
import { validate_asm } from "./lift_asm.ts";

let unroll2_on = true;

export function loop2_unroll_enabled(): boolean {
	return unroll2_on;
}

export function set_loop2_unroll_enabled(enabled: boolean): void {
	unroll2_on = enabled;
}

const NUMERIC_RE = /^\d+$/;
const LABEL_LINE_RE = /^([A-Za-z_.$][\w.$]*|\d+):$/;
const MAX_BODY = 30;
const SINGLE_GUARD_OPS = new Set(["cbz", "cbnz"]);

/** Find the header line of the first unrollable cycle, or null. Returns the
 *  cycle bounds too: the caller (the driver) hands `e` straight to
 *  apply_unroll — re-deriving it there cost a second full-program table
 *  build per rewrite. */
function find_unroll_one(
	lines: string[],
	done: Set<string>,
): { h: number; e: number; guard_len: number } | null {
	const { parsed, labels, jumps } = build_tables(lines);

	const targeted = new Set<number>();
	// First unconditional backward jump per target (jumps order) — the
	// back-edge lookup below, without a whole-program jump scan per label.
	const back_edge = new Map<number, number>();
	for (const j of jumps) {
		if (j.target === null) continue;
		targeted.add(j.target);
		if (!j.cond && j.from > j.target && !back_edge.has(j.target)) back_edge.set(j.target, j.from);
	}

	for (const [name, positions] of labels) {
		if (positions.length !== 1 || NUMERIC_RE.test(name)) continue;
		if (done.has(name)) continue;
		const h = positions[0];
		// The back-edge: unconditional jump to h from below.
		const e = back_edge.get(h) ?? -1;
		if (e === -1) continue;

		// Validate the cycle: straight-line (no calls/exits/indirect
		// transfers), no jump-targeted inner label, size cap.
		let ok = true;
		let body_len = 0;
		for (let k = h + 1; k < e && ok; k++) {
			if (targeted.has(k)) ok = false;
			const c = parsed[k];
			if (!c) continue;
			body_len++;
			if (c.op === "bl" || c.op === "blr" || c.op === "br" || c.op === "ret" || c.op === "svc") {
				ok = false;
			}
		}
		if (!ok || body_len === 0 || body_len > MAX_BODY) continue;

		// Guard shape: the two lines after the header label are
		// `cmp …` + `b.cond exit`, with the branch target outside the
		// cycle (the while-dispatch's fixed emission).
		// A single compare-and-branch (`cbz`/`cbnz`, the `== 0` / `!= 0`
		// literal-compare forms) is a one-line guard.
		const first = parsed[h + 1];
		const single = !!first && SINGLE_GUARD_OPS.has(first.op);
		const guard_len = single ? 1 : 2;
		const guard_br = parsed[h + guard_len];
		if (single) {
			if (h + 1 >= e) continue;
		} else if (
			!first ||
			first.op !== "cmp" ||
			!guard_br ||
			!guard_br.op.startsWith("b.") ||
			h + 2 >= e
		) {
			continue;
		}
		const br_target = guard_br!.operands[guard_br!.operands.length - 1];
		if (!br_target || br_target.kind !== "label") continue;
		const resolved = resolve_label(labels, br_target.name, h + guard_len);
		if (resolved === null || (resolved > h && resolved < e)) continue;

		return { h, e, guard_len };
	}
	return null;
}

function resolve_label(labels: Map<string, number[]>, token: string, from: number): number | null {
	const m = /^(\d+)([fb])$/.exec(token);
	if (m) {
		const ps = labels.get(m[1]);
		if (!ps) return null;
		if (m[2] === "f") {
			for (const p of ps) if (p > from) return p;
			return null;
		}
		for (let k = ps.length - 1; k >= 0; k--) if (ps[k] < from) return ps[k];
		return null;
	}
	const ps = labels.get(token);
	return ps && ps.length > 0 ? ps[0] : null;
}

/** Apply the ×2 unroll at header line `h` with back-edge `e` (already
 *  resolved by the finder — no second table build). */
function apply_unroll(lines: string[], h: number, e: number, guard_len: number): string[] | null {
	const guard = lines.slice(h + 1, h + 1 + guard_len); // cmp + b.cond, or cbz-style
	const body = lines.slice(h + 1 + guard_len, e); // body + update marker + increment
	const body_dup: string[] = [];
	for (const line of body) {
		const t = line.trim();
		if (LABEL_LINE_RE.exec(t)) continue; // untargeted marker: drop in the copy
		if (!t || t.startsWith("//") || t.startsWith(".")) {
			body_dup.push(line); // directives/blanks ride along verbatim
			continue;
		}
		body_dup.push(line);
	}

	const out = lines.slice();
	// Pre-guard before the header label (the label ends up directly
	// before BODY-1; the back-edge re-enters there, past the pre-guard).
	out.splice(h, 0, ...guard);
	const e2 = e + guard.length;
	// Second copy right before the back-edge: guard first (pricing the
	// exit), then the duplicated body.
	out.splice(e2, 0, ...guard, ...body_dup);
	return out;
}

/**
 * Validate ONLY the function chunk the rewrite touched. The pass's safety
 * net ("never ship a broken rewrite") used to re-validate the ENTIRE
 * program per rewrite — every instruction in every function re-parsed per
 * round. The rewrite only splices lines into one function, so per-chunk
 * validation sees the same state the whole-file pass would at that point
 * (entries reset flag/sp tracking) at a fraction of the cost. Branches to
 * labels outside the chunk are external references here, not emission bugs.
 */
function validate_chunk(code: string[], header_idx: number): boolean {
	const n = code.length;
	let start = 0;
	let prev = "";
	for (let i = 0; i < header_idx; i++) {
		const t = code[i].trim();
		if (!t) continue;
		if (
			(prev === "ret" && !is_panic_stub(t)) ||
			prev.startsWith(".data") ||
			prev.startsWith(".p2align") ||
			prev.startsWith(".text")
		) {
			start = i;
		}
		prev = t;
	}
	let end = n;
	prev = "";
	for (let i = start; i < n; i++) {
		const t = code[i].trim();
		if (!t) continue;
		if (
			i > start &&
			((prev === "ret" && !is_panic_stub(t)) ||
				prev.startsWith(".data") ||
				prev.startsWith(".p2align") ||
				prev.startsWith(".text"))
		) {
			end = i;
			break;
		}
		prev = t;
	}
	const errors = validate_asm(code.slice(start, end).join("\n"), {
		allow_external_branch_targets: true,
	});
	return errors.length === 0;
}

/**
 * Phase entry — unroll each eligible validated cycle once (≤ 8 rounds;
 * a cycle's label name unrolls at most once).
 */
export function unroll_loops_x2(code: string): string {
	return join_lines(unroll_loops_x2_lines(split_lines(code)));
}

/** unroll_loops_x2 over lines: returns `input` itself when nothing changed. */
export function unroll_loops_x2_lines(input: string[]): string[] {
	if (!unroll2_on) return input;
	const done = new Set<string>();
	// One line array across rounds (each round used to join and re-split
	// the whole program text twice).
	let lines = input.slice();
	let changed = false;
	for (let round = 0; round < 8; round++) {
		const found = find_unroll_one(lines, done);
		if (found === null) break;
		const name = (LABEL_LINE_RE.exec(lines[found.h].trim())?.[1] ?? "").trim();
		const next_lines = apply_unroll(lines, found.h, found.e, found.guard_len);
		if (next_lines === null) break;
		// Never ship a broken rewrite: validate the function the rewrite
		// touched (the header label moved `guard.length` lines down).
		if (!validate_chunk(next_lines, found.h + found.guard_len)) break;
		if (name) done.add(name);
		lines = next_lines;
		changed = true;
	}
	return changed ? lines : input;
}
