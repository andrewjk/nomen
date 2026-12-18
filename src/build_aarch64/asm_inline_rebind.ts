import { FunctionExtents, function_names } from "./asm_function_extent.ts";

/**
 * Inlined-method receiver rebinding without the save.
 *
 * An inlined method body addresses its receiver through x19 (its first
 * parameter through x20, ...), so the call site rebinds:
 *
 *     str x19, [sp, #-16]!
 *     mov x19, x20
 *     ...body, reading x19...
 *     ldr x19, [sp], #16
 *
 * When the source (x20 here) holds still for the whole body, the body can
 * read it directly: the save, the move and the restore go, and the body's
 * x19 becomes x20. Conditions, for the region between the move and the
 * restore:
 *
 * - neither register is written in it (nested rebindings of either are
 *   removed first, innermost out, or block the outer one);
 * - with a call in it, the source is callee-saved (x19–x28) so it
 *   survives the call as x19 did;
 * - control enters only at the top and leaves only at the bottom: every
 *   branch in it targets a label in it, and no branch outside targets one
 *   of its labels; no `ret`, `br` or `blr`;
 * - the stack is touched only by balanced writeback pushes and pops and
 *   no instruction reads or copies sp (removing the push moves sp by 16).
 *
 * Kill switch: `set_inline_rebind_enabled(false)`.
 */

let enabled = true;

export function set_inline_rebind_enabled(on: boolean): void {
	enabled = on;
}

const PUSH_RE = /^str (x(?:19|2[0-8])), \[sp, #-16\]!$/;
const LABEL_RE = /^([\w.$]+):$/;
const BRANCH_RE = /^(?:b|b\.\w+|bl|cbn?z\s+[xw]\d+,|tbn?z\s+[xw]\d+, #\d+,)\s*([\w.$]+)$/;

function code_of(line: string): string {
	return line.indexOf("//") < 0 ? line.trim() : line.replace(/\s*\/\/.*$/, "").trim();
}

/** Label → the lines that branch to it. The rewrites below only rename
 *  registers and blank the push/move/restore, so branch targets (and the
 *  lines holding them) never change during the pass. */
function branch_refs(lines: string[]): Map<string, number[]> {
	const refs = new Map<string, number[]>();
	for (let q = 0; q < lines.length; q++) {
		const b = BRANCH_RE.exec(code_of(lines[q]));
		if (!b) continue;
		const list = refs.get(b[1]);
		if (list) list.push(q);
		else refs.set(b[1], [q]);
	}
	return refs;
}

function writes(t: string, num: string): boolean {
	// The leading operand of a defining op, or either of an ldp pair, or a
	// writeback base.
	const m = /^(\w+(?:\.\w+)?)\s+(.*)$/.exec(t);
	if (!m) return false;
	const op = m[1];
	const ops = m[2];
	const re = new RegExp(`^[xw]${num}\\b`);
	if (
		/^(str\w*|stp|stur\w*|cmp|cmn|tst|ccmp|ccmn|b|b\.\w+|cbn?z|tbn?z|ret|br|blr|bl|svc|fcmp\w*)$/.test(
			op,
		)
	) {
		// Writeback stores move their base.
		const wb = /\[([xw]\d+)[^\]]*\]!|\[([xw]\d+)\],/.exec(ops);
		if (wb && (wb[1] ?? wb[2]).slice(1) === num) return true;
		return false;
	}
	if (re.test(ops)) return true;
	if (op === "ldp" || op === "ldnp") {
		const second = ops.split(",")[1]?.trim() ?? "";
		if (re.test(second)) return true;
	}
	const wb = /\[([xw]\d+)[^\]]*\]!|\[([xw]\d+)\],/.exec(ops);
	if (wb && (wb[1] ?? wb[2]).slice(1) === num) return true;
	return false;
}

function try_region(lines: string[], i: number, refs: Map<string, number[]>): boolean {
	const push = PUSH_RE.exec(code_of(lines[i]));
	if (!push) return false;
	const r = push[1];
	let mi = i + 1;
	while (mi < lines.length && code_of(lines[mi]) === "") mi++;
	const mv = new RegExp(`^mov ${r}, (x\\d+)$`).exec(code_of(lines[mi] ?? ""));
	if (!mv) return false;
	const k = mv[1];
	if (k === r || k === "x29" || k === "x30") return false;
	// The matching restore.
	let depth = 0;
	let j = -1;
	for (let q = mi + 1; q < lines.length; q++) {
		const t = code_of(lines[q]);
		if (t === "") continue;
		if (/^\.p2align|^\.data|^\.text/.test(t)) return false;
		if (/\[sp, #-\d+\]!$/.test(t)) {
			depth++;
			continue;
		}
		if (/\[sp\], #\d+$/.test(t)) {
			if (depth === 0) {
				if (t === `ldr ${r}, [sp], #16`) j = q;
				break;
			}
			depth--;
			continue;
		}
	}
	if (j < 0) return false;
	const rn = r.slice(1);
	const kn = k.slice(1);
	const callee_saved_k = /^x(19|2[0-8])$/.test(k);
	const inside = new Set<string>();
	for (let q = mi + 1; q < j; q++) {
		const lm = LABEL_RE.exec(code_of(lines[q]));
		if (lm) inside.add(lm[1]);
	}
	// Control flow and the stack decide whether the region can change at
	// all; the registers decide which rewrite.
	let has_call = false;
	let k_stable = true;
	for (let q = mi + 1; q < j; q++) {
		const t = code_of(lines[q]);
		if (t === "" || LABEL_RE.test(t)) continue;
		if (/^(ret|br|blr)\b/.test(t)) return false;
		if (/^bl\b/.test(t)) has_call = true;
		if (/\bsp\b/.test(t)) {
			// Only writeback pushes/pops (balanced: checked above).
			if (!/\[sp, #-\d+\]!$/.test(t) && !/\[sp\], #\d+$/.test(t)) return false;
		}
		if (writes(t, rn)) return false;
		if (writes(t, kn)) k_stable = false;
		const b = BRANCH_RE.exec(t);
		if (b && !/^bl\b/.test(t) && !inside.has(b[1])) return false;
	}
	for (const label of inside) {
		for (const q of refs.get(label) ?? []) {
			if (q <= mi || q >= j) return false;
		}
	}
	let target = k;
	if (!k_stable || (has_call && !callee_saved_k)) {
		// The source moves (or a call clobbers it): give the body a callee-
		// saved register of its own, saved once by the function instead.
		const fresh = fresh_register(lines, i, j);
		if (!fresh) return false;
		target = fresh;
		lines[mi] = lines[mi].replace(code_of(lines[mi]), `mov ${fresh}, ${k}`);
	} else {
		lines[mi] = "";
	}
	const tn = target.slice(1);
	const re = new RegExp(`\\b([xw])${rn}\\b`, "g");
	for (let q = mi + 1; q < j; q++) {
		lines[q] = lines[q].replace(re, (_m, p) => `${p}${tn}`);
	}
	lines[i] = "";
	lines[j] = "";
	return true;
}

const CALLEE_SAVED = ["x28", "x27", "x26", "x25", "x24", "x23", "x22", "x21"];

/** Function entry line → the registers this pass already saves there. A
 *  region can reuse one its own lines don't name: each is live only
 *  inside the regions that took it, and those never overlap. */
let added = new Map<number, string[]>();

/** function_names of the text being rewritten (the pass renames registers
 *  and blanks lines, never a label, branch or call). */
let names: Set<string> | null = null;

/** Function extents of that text, memoized: the pass's edits are all in
 *  place (no line added or removed, labels and frame pushes untouched), so
 *  they hold for the whole pass. */
let extents: FunctionExtents | null = null;

function extents_of(lines: string[]): FunctionExtents {
	names ??= function_names(lines);
	extents ??= new FunctionExtents(lines, names);
	return extents;
}

function fresh_register(lines: string[], i: number, j: number): string | null {
	// The function's real entry: a label after a mid-body `.p2align`
	// (asm_function_extent.ts) belongs to the function above it.
	const start = extents_of(lines).start(i);
	if (start < 0) return null;
	const mine = added.get(start) ?? [];
	for (const r of mine) {
		const re = new RegExp(`\\b[xw]${r.slice(1)}\\b`);
		let named = false;
		for (let q = i; q <= j && !named; q++) named = re.test(code_of(lines[q]));
		if (!named) return r;
	}
	const fresh = add_function_save(lines, start, i);
	if (fresh) added.set(start, [...mine, fresh]);
	return fresh;
}

/** A line's instructions: entries this pass extended hold several. */
function parts(line: string): string[] {
	return line.split("\n").map(code_of);
}

/** What add_function_save needs of a function's frame: where its
 *  prologue push is, its frame restores and its `ret`s. */
interface FrameShape {
	entry: number;
	restores: number[];
	rets: number[];
}

/** Function entry line → its frame shape, or null when the frame isn't the
 *  standard one. Held for the whole pass: the pass blanks pushes, moves and
 *  restores of x19–x28, renames registers and appends to the entry and
 *  restore lines, none of which changes what frame_shape looks at. */
let shapes = new Map<number, FrameShape | null>();

function frame_shape(lines: string[], start: number, end: number): FrameShape | null {
	let entry = start + 1;
	while (entry < end) {
		const t = code_of(lines[entry]);
		if (t === "" || t.startsWith(".globl") || /^[\w.$]+ = [\w.$]+$/.test(t)) {
			entry++;
			continue;
		}
		break;
	}
	if (parts(lines[entry] ?? "")[0] !== "stp x29, x30, [sp, #-16]!") return null;
	// The frame size: x29-relative accesses must stay below it (incoming
	// stack arguments would move with the extra push).
	let frame = -1;
	for (let q = entry + 1; q < end; q++) {
		const t = parts(lines[q]).at(-1) ?? "";
		const m = /^sub sp, sp, #(\d+)$/.exec(t);
		if (m) frame = Number(m[1]);
		if (t === "mov x29, sp") break;
		if (LABEL_RE.test(t) || /^(b|b\.\w+|cbn?z|tbn?z|ret|bl)\b/.test(t)) return null;
	}
	if (frame < 0) return null;
	const restores: number[] = [];
	const rets: number[] = [];
	for (let q = start; q < end; q++) {
		const t = code_of(lines[q]);
		for (const m of t.matchAll(/\[x29, #(\d+)\]/g)) if (Number(m[1]) + 16 > frame) return null;
		if (/\[x29\]/.test(t) && frame < 16) return null;
		if (parts(lines[q]).includes("ldp x29, x30, [sp], #16")) restores.push(q);
		if (t === "ret") rets.push(q);
	}
	if (restores.length === 0) return null;
	return { entry, restores, rets };
}

/** A line that may name one of CALLEE_SAVED (a cheap first look). */
const CANDIDATE_RE = /[xw]2[1-8]/;

/** Adds a save of an unused callee-saved register to the function around
 *  line `at` (first push after `stp x29, x30`, its restore right before
 *  every `ldp x29, x30`) and returns it; null when the function's frame
 *  isn't the standard shape or no register is free. */
function add_function_save(lines: string[], start: number, at: number): string | null {
	// Every epilogue gets the restore, those past a mid-body `.p2align`
	// included: the function runs to its real end.
	const end = extents_of(lines).end(start);
	if (end <= at) return null;
	let shape = shapes.get(start);
	if (shape === undefined) {
		shape = frame_shape(lines, start, end);
		shapes.set(start, shape);
	}
	if (!shape) return null;
	const { entry, restores } = shape;
	// Every `ret` must follow a frame restore, or the save would leak.
	// (Checked each time: blanking a restore of x19–x28 can uncover one.)
	for (const q of shape.rets) {
		let p = q - 1;
		while (p > start && code_of(lines[p]) === "") p--;
		if (parts(lines[p]).at(-1) !== "ldp x29, x30, [sp], #16") return null;
	}
	// The registers it names now (renames move them during the pass).
	const used = new Set<string>();
	for (let q = start; q < end; q++) {
		if (!CANDIDATE_RE.test(lines[q])) continue;
		for (const m of code_of(lines[q]).matchAll(/\b[xw](2[1-8])\b/g)) used.add(`x${m[1]}`);
	}
	const fresh = CALLEE_SAVED.find((r) => !used.has(r));
	if (!fresh) return null;
	const indent = lines[entry].match(/^\s*/)?.[0] ?? "";
	for (const q of restores) lines[q] = `${indent}ldr ${fresh}, [sp], #16\n${lines[q]}`;
	lines[entry] = `${lines[entry]}\n${indent}str ${fresh}, [sp, #-16]!`;
	return fresh;
}

export function remove_inline_rebinds_lines(input: string[]): string[] {
	if (!enabled) return input;
	added = new Map();
	shapes = new Map();
	names = null;
	extents = null;
	let lines: string[] | null = null;
	const refs = branch_refs(input);
	// Innermost first: walk pushes from the bottom up, repeating while a
	// removal unblocks an outer rebinding.
	for (let round = 0; round < 4; round++) {
		let changed = false;
		const cur = lines ?? input;
		for (let i = cur.length - 1; i >= 0; i--) {
			if (!PUSH_RE.test(code_of(cur[i]))) continue;
			if (!lines) lines = input.slice();
			if (try_region(lines, i, refs)) changed = true;
		}
		if (!changed) break;
	}
	return lines ?? input;
}
