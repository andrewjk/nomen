import { join_lines, lines_include, split_lines } from "../build_common/asm_lines.ts";
import { analyze_function_at_lines } from "./asm_cycle_dead_moves.ts";
import { compute_live_in, live_before, mask_from_names, xw_live } from "./asm_liveness.ts";
/**
 * Splice parameter re-homing.
 *
 * An inline splice (build_inline_method / build_inline_function) parks its
 * self and params in x19–x22, saving the host's value around the body:
 *
 *     str x20, [sp, #-16]!
 *     mov x20, x1
 *     ... body reads x20 ...
 *     ldr x20, [sp], #16
 *
 * Nested splices stack these pairs, and every restore is a store-to-load
 * round trip the next use of the register waits on (Map.get_or spliced into
 * LRU.get carried seven pairs around a four-load probe loop).
 *
 * When the region between such a pair makes no call, never addresses sp
 * directly, has no jump in or out, and writes the register before reading
 * it, the body's register can be any free caller-saved one instead. This
 * pass renames it to one that appears nowhere else in the function and
 * deletes the pair, so the host's value never leaves its register.
 */

const PUSH_RE = /^(str|stp) .*\[sp, #-16\]!$/;
const POP_RE = /^(ldr|ldp) .*\[sp\], #16$/;
const SAVE_RE = /^str (x(?:19|2[0-2])), \[sp, #-16\]!$/;
const STP_FRAME = "stp x29, x30, [sp, #-16]!";
// Caller-saved registers the splice body may take over. Not x16/x17: they
// are the intra-statement scratch pool, which later passes (loop slot
// promotion) take without a liveness check.
const SPARE_REGS = ["x15", "x14", "x13", "x12", "x7", "x6", "x5", "x4", "x3"];
// A def of the register that reads nothing but other registers / literals.
const DEF_OPS = new Set([
	"mov",
	"ldr",
	"ldrb",
	"ldrh",
	"ldrsw",
	"add",
	"sub",
	"and",
	"orr",
	"eor",
	"lsl",
	"lsr",
	"asr",
	"mul",
	"madd",
	"msub",
	"neg",
	"adr",
	"adrp",
]);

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

function reg_re(reg: string): RegExp {
	return new RegExp(`\\b[xw]${reg.slice(1)}\\b`);
}

function reg_re_g(reg: string): RegExp {
	return new RegExp(`\\b([xw])${reg.slice(1)}\\b`, "g");
}

/** A spare not named in lines (i, j) and dead just after the push at i,
 *  by exact liveness over the function as it now stands. */
function dead_spare(lines: string[], i: number, j: number): string | undefined {
	const candidates = SPARE_REGS.filter((r) => {
		const re = reg_re(r);
		for (let k = i + 1; k < j; k++) if (re.test(lines[k])) return false;
		return true;
	});
	if (candidates.length === 0) return undefined;
	const entry = analyze_function_at_lines(lines, i);
	if (!entry) return undefined;
	if ((entry.a.line_block?.[i - entry.offset] ?? -1) < 0) return undefined;
	// The call model reads x0–x8 at every `bl`; the arg slots here are
	// never written for the call (the emitter loads args right before it),
	// so exclude the candidate from those adds — staging-elide's verdict.
	// Likewise `svc` reads x0–x17 in the model, but the kernel reads only
	// the syscall argument registers (x0–x5, x16): a panic's exit call in
	// the body must not pin x6/x7/x12–x15.
	return candidates.find((r) => {
		const exclude = mask_from_names([r]);
		const reads = /^x[345]$/.test(r) ? undefined : exclude;
		const live_in = compute_live_in(entry.a, exclude, reads);
		return !xw_live(live_before(entry.a, live_in, i - entry.offset, exclude, reads), r);
	});
}

/** Rewrite one function's lines [start, end). Returns whether it changed.
 *  `jumps_to` maps each label to the lines (program-wide) that branch to it. */
function rehome_function(
	lines: string[],
	start: number,
	end: number,
	jumps_to: Map<string, number[]>,
): boolean {
	const text = (i: number) => lines[i].trim();
	// Registers already named anywhere in the function are off limits.
	const used = new Set<string>();
	for (let i = start; i < end; i++) {
		for (const m of text(i).matchAll(/\b[xw](\d+)\b/g)) used.add(`x${m[1]}`);
	}
	// Spares handed to earlier regions, by the line span they live in:
	// disjoint regions may share one.
	const taken = new Map<string, [number, number][]>();
	let changed = false;
	// Innermost pairs first: nested splices all park self in x19, and an
	// outer rename would turn the inner pair into a save of the spare.
	for (let i = end - 1; i >= start; i--) {
		const sm = SAVE_RE.exec(text(i));
		if (!sm) continue;
		const reg = sm[1];
		// The matching restore: the pop that brings sp back to this depth.
		let depth = 0;
		let j = -1;
		let ok = true;
		for (let k = i + 1; k < end && ok; k++) {
			const t = text(k);
			if (t === "") continue;
			if (PUSH_RE.test(t)) {
				depth++;
				continue;
			}
			if (POP_RE.test(t)) {
				if (depth === 0) {
					if (t === `ldr ${reg}, [sp], #16`) j = k;
					else ok = false;
					break;
				}
				depth--;
				continue;
			}
			// Calls clobber the spare registers; direct sp addressing would
			// shift once the pair goes; a return leaves the region.
			if (/^(bl|blr|ret|br)\b/.test(t) || /\bsp\b/.test(t)) ok = false;
		}
		if (!ok || j < 0) continue;
		// Single entry and exit: no jump from outside to a label inside, and
		// no jump from inside to a label outside.
		const inside = new Set<string>();
		for (let k = i + 1; k < j; k++) {
			const l = label_of(text(k));
			if (l) inside.add(l);
		}
		for (const l of inside) {
			for (const from of jumps_to.get(l) ?? []) {
				if (from <= i || from >= j) ok = false;
			}
		}
		for (let k = i + 1; k < j && ok; k++) {
			const target = branch_target(text(k));
			if (target !== undefined && !inside.has(target)) ok = false;
		}
		if (!ok) continue;
		// The first mention must be a plain def that doesn't read the
		// register (the old value is dead inside the region), with no label
		// before it.
		const rre = reg_re(reg);
		let first = -1;
		for (let k = i + 1; k < j; k++) {
			const t = text(k);
			if (label_of(t)) break;
			if (!rre.test(t)) continue;
			const m = /^(\w+) ([xw]\d+), (.*)$/.exec(t);
			if (m && DEF_OPS.has(m[1]) && m[2] === reg && !rre.test(m[3])) first = k;
			break;
		}
		if (first < 0) continue;
		let spare = SPARE_REGS.find(
			(r) => !used.has(r) && !(taken.get(r) ?? []).some(([a, b]) => a <= j && i <= b),
		);
		// Every spare is named somewhere in the function: one that the
		// region never names and that is dead where the region starts
		// still works — single entry/exit and no mention inside mean its
		// value at the pop is its value at the push, so dead before is
		// dead after too.
		if (!spare) spare = dead_spare(lines, i, j);
		if (!spare) continue;
		const spans = taken.get(spare);
		if (spans) spans.push([i, j]);
		else taken.set(spare, [[i, j]]);
		const g = reg_re_g(reg);
		for (let k = i + 1; k < j; k++) {
			if (rre.test(text(k))) lines[k] = lines[k].replace(g, (_m, p) => `${p}${spare.slice(1)}`);
		}
		lines[i] = "";
		lines[j] = "";
		changed = true;
	}
	return changed;
}

export function rehome_splice_registers(code: string): string {
	return join_lines(rehome_splice_registers_lines(split_lines(code)));
}

/** rehome_splice_registers over lines: returns `input` itself when nothing changed. */
export function rehome_splice_registers_lines(input: string[]): string[] {
	if (!lines_include(input, "[sp, #-16]!")) return input;
	const lines = input.slice();
	// Function entries: a frame-record push straight after a label, alias or
	// directive (a raw block's own fp/lr push is not one), so the "named
	// nowhere else" test covers the whole function.
	const entries: number[] = [];
	const jumps_to = new Map<string, number[]>();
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
		const target = branch_target(t);
		if (target !== undefined) {
			const list = jumps_to.get(target);
			if (list) list.push(i);
			else jumps_to.set(target, [i]);
		}
		prev = t;
	}
	let any = false;
	for (let c = 0; c < entries.length; c++) {
		const end = c + 1 < entries.length ? entries[c + 1] : lines.length;
		if (rehome_function(lines, entries[c], end, jumps_to)) any = true;
	}
	return any ? lines : input;
}
