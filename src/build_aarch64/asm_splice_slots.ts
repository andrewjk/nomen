import { join_lines, lines_include, split_lines } from "../build_common/asm_lines.ts";
import { is_call, is_unconditional_exit, line_op } from "./asm_classify.ts";
/**
 * Splice frame-slot re-homing.
 *
 * A free-function splice (build_inline_function) homes a borrowed `string`
 * param (ptr, len) and a `ref` scalar param (the caller's address) in frame
 * slots, the standalone prologue's shape, and marks the splice:
 *
 *     str x0, [x29, #64]
 *     str x1, [x29, #72]
 *     str x2, [x29, #80]
 *     // splice_slots .inline_fn_ret_6 64 72 80
 *     ... body reads the slots ...
 *     .inline_fn_ret_6:
 *
 * The standalone leaf keeps such slots in spare registers
 * (keep_leaf_slots_in_registers); spliced, a body loop reloaded them every
 * iteration (json_skip_ws in json-serde ran 8–18% slower spliced than
 * called). When the region makes no call, has no jump in from outside, and
 * a slot is only read after its entry store, this pass turns the store into
 * a move to a caller-saved register named nowhere else in the function and
 * every read into a move from it. The markers are always stripped.
 */

const MARKER_RE = /^\/\/ splice_slots (\S+) ([\d ]+)$/;
const STP_FRAME = "stp x29, x30, [sp, #-16]!";
// Same pool as asm_splice_regs.ts: not x16/x17 (the intra-statement scratch
// pool later passes take without a liveness check).
const SPARE_REGS = ["x15", "x14", "x13", "x12", "x7", "x6", "x5", "x4", "x3"];
const SCAN_BACK = 64;

function label_of(line: string): string | undefined {
	const m = /^([\w.$]+):$/.exec(line);
	return m ? m[1] : undefined;
}

function branch_target(line: string): string | undefined {
	const m = /^(?:b(?:\.\w+)?|cbn?z|tbn?z)\s+(.*)$/.exec(line);
	if (!m) return undefined;
	const parts = m[1].split(",");
	return parts[parts.length - 1].trim();
}

/** A frame access `op a[, b], [x29, #k]` (no writeback). */
interface Access {
	op: string;
	regs: string[];
	k: number;
}

function frame_access(line: string): Access | undefined {
	const m = /^(\w+) ([xw]\d+|xzr|wzr)(?:, ([xw]\d+|xzr|wzr))?, \[x29, #(\d+)\]$/.exec(line);
	if (!m) return undefined;
	return { op: m[1], regs: m[3] ? [m[2], m[3]] : [m[2]], k: Number(m[4]) };
}

/** Byte span [k, k + size) an access covers. */
function access_size(a: Access): number {
	const w = a.regs[0].startsWith("w");
	if (a.op === "ldp" || a.op === "stp") return w ? 8 : 16;
	if (a.op === "ldrb" || a.op === "strb" || a.op === "ldrsb") return 1;
	if (a.op === "ldrh" || a.op === "strh" || a.op === "ldrsh") return 2;
	if (a.op === "ldrsw") return 4;
	return w ? 4 : 8;
}

/** Whether a line touches frame bytes [o, o + 8) in a way other than a
 *  plain `frame_access`: an address take or an unparsed x29 form. */
function opaque_frame_use(line: string, o: number): boolean {
	if (!/\bx29\b/.test(line)) return false;
	if (frame_access(line)) return false;
	const m = /\bx29, #(\d+)/.exec(line);
	if (!m) return /\[x29\]/.test(line) && o === 0;
	const k = Number(m[1]);
	return k < o + 8 && o < k + 16;
}

/** A call, or a way out of the function (`b` jumps are handled by the
 *  label and branch-target checks). */
function calls_or_leaves(t: string): boolean {
	const op = line_op(t);
	return op !== null && (is_call(op) || (is_unconditional_exit(op) && op !== "b"));
}

/** How a line touches the 8-byte frame slot at `o`: an exact x-register
 *  store or load (an x-form ldp/stp half counts), nothing, or anything
 *  else (an address take, a partial or w-width access). */
function touch(line: string, o: number): "none" | "store" | "read" | "bad" {
	if (opaque_frame_use(line, o)) return "bad";
	const a = frame_access(line);
	if (!a) return "none";
	const size = access_size(a);
	if (!(a.k < o + 8 && o < a.k + size)) return "none";
	const exact = a.k === o || (size === 16 && a.k + 8 === o);
	if (!exact || !a.regs[0].startsWith("x")) return "bad";
	if (a.op === "str" || a.op === "stp") return "store";
	if (a.op === "ldr" || a.op === "ldp") return "read";
	return "bad";
}

function rehome_function(lines: string[], start: number, end: number): boolean {
	const text = (i: number) => lines[i].trim();
	const used = new Set<string>();
	for (let i = start; i < end; i++) {
		for (const m of text(i).matchAll(/\b[xw](\d+)\b/g)) used.add(`x${m[1]}`);
	}
	// Labels and the lines that branch to them, within the function.
	const label_line = new Map<string, number>();
	const jumps_to = new Map<string, number[]>();
	for (let i = start; i < end; i++) {
		const t = text(i);
		const l = label_of(t);
		if (l) label_line.set(l, i);
		const target = branch_target(t);
		if (target !== undefined) {
			const list = jumps_to.get(target);
			if (list) list.push(i);
			else jumps_to.set(target, [i]);
		}
	}
	const taken = new Map<string, [number, number][]>();
	let changed = false;
	for (let m = start; m < end; m++) {
		const mm = MARKER_RE.exec(text(m));
		if (!mm) continue;
		lines[m] = "";
		const e = label_line.get(mm[1]);
		if (e === undefined || e < m) continue;
		const offsets = mm[2].trim().split(" ").map(Number);
		// The region: no call or return, and no jump in from outside.
		let ok = true;
		for (let k = m + 1; k < e && ok; k++) {
			const t = text(k);
			if (calls_or_leaves(t)) ok = false;
			const l = label_of(t);
			if (l) {
				for (const from of jumps_to.get(l) ?? []) {
					if (from <= m || from >= e) ok = false;
				}
			}
		}
		if (!ok) continue;
		// Per slot: the entry store (scanning back from the marker through
		// straight-line code) and its reads up to the end label.
		const plan = new Map<number, { store: number; reads: number[] }>();
		for (const o of offsets) {
			let store = -1;
			const reads: number[] = [];
			let good = true;
			// Earlier passes may have scheduled the entry store past the
			// marker: look forward through straight-line code first.
			let from = m + 1;
			for (let k = m + 1; k < e; k++) {
				const t = text(k);
				if (t === "" || t.startsWith("//")) continue;
				if (label_of(t) || branch_target(t) !== undefined || calls_or_leaves(t)) break;
				const u = touch(t, o);
				if (u === "none") continue;
				if (u === "store") {
					store = k;
					from = k + 1;
				}
				break;
			}
			for (let k = m - 1; store < 0 && k >= start && k >= m - SCAN_BACK && good; k--) {
				const t = text(k);
				if (t === "" || t.startsWith("//")) continue;
				if (label_of(t) || branch_target(t) !== undefined || calls_or_leaves(t)) {
					good = false;
					break;
				}
				const u = touch(t, o);
				if (u === "store") store = k;
				else if (u === "read") reads.push(k);
				else if (u === "bad") good = false;
			}
			if (!good || store < 0) continue;
			for (let k = from; k < e && good; k++) {
				const u = touch(text(k), o);
				if (u === "read") reads.push(k);
				else if (u !== "none") good = false;
			}
			if (good) plan.set(o, { store, reads });
		}
		if (plan.size === 0) continue;
		// Assign spares; a slot with none left keeps its frame home.
		const spare_of = new Map<number, string>();
		for (const [o, p] of plan) {
			const spare = SPARE_REGS.find(
				(r) => !used.has(r) && !(taken.get(r) ?? []).some(([a, b]) => a <= e && p.store <= b),
			);
			if (!spare) continue;
			spare_of.set(o, spare);
			const spans = taken.get(spare);
			if (spans) spans.push([p.store, e]);
			else taken.set(spare, [[p.store, e]]);
		}
		if (spare_of.size === 0) continue;
		// Rewrite each touched line once, half by half.
		const touched = new Set<number>();
		for (const [o, p] of plan) {
			if (!spare_of.has(o)) continue;
			touched.add(p.store);
			for (const r of p.reads) touched.add(r);
		}
		for (const k of touched) {
			const a = frame_access(text(k))!;
			const indent = /^\s*/.exec(lines[k])![0];
			const out: string[] = [];
			const is_store = a.op === "str" || a.op === "stp";
			a.regs.forEach((reg, h) => {
				const off = a.k + 8 * h;
				const spare = spare_of.get(off);
				const w = reg.startsWith("w");
				const sp = spare ? (w ? `w${spare.slice(1)}` : spare) : undefined;
				if (is_store) {
					out.push(sp ? `mov ${sp}, ${reg}` : `str ${reg}, [x29, #${off}]`);
				} else {
					out.push(sp ? `mov ${reg}, ${sp}` : `ldr ${reg}, [x29, #${off}]`);
				}
			});
			lines[k] = out.map((l) => indent + l).join("\n");
		}
		changed = true;
	}
	return changed;
}

export function rehome_splice_slots(code: string): string {
	return join_lines(rehome_splice_slots_lines(split_lines(code)));
}

/** rehome_splice_slots over lines: returns `input` itself when nothing changed. */
export function rehome_splice_slots_lines(input: string[]): string[] {
	if (!lines_include(input, "// splice_slots ")) return input;
	const lines = input.slice();
	const entries: number[] = [];
	let prev = "";
	for (let i = 0; i < lines.length; i++) {
		const t = lines[i].trim();
		if (t === "") continue;
		if (
			t === STP_FRAME &&
			(prev.endsWith(":") || /^[\w.$]+ = [\w.$]+$/.test(prev) || prev.startsWith(".globl"))
		) {
			entries.push(i);
		}
		prev = t;
	}
	for (let c = 0; c < entries.length; c++) {
		const end = c + 1 < entries.length ? entries[c + 1] : lines.length;
		rehome_function(lines, entries[c], end);
	}
	// Any marker outside a recognised function body.
	for (let i = 0; i < lines.length; i++) {
		if (MARKER_RE.test(lines[i].trim())) lines[i] = "";
	}
	return lines;
}
