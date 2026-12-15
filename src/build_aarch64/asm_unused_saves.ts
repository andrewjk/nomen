import { join_lines, split_lines } from "../build_common/asm_lines.ts";
/**
 * Unused callee-saved register elision.
 *
 * The prologue pushes every register the function might use — the NIR
 * allocator's set plus the loop-promotion claims — before the body is
 * built, and the asm passes that run afterwards (copy coalescing, dead-move
 * elimination, folds) can leave some of them with no use at all. Each one
 * still costs a `str xN, [sp, #-16]!` on entry and an `ldr xN, [sp], #16`
 * on every return (Map.find_slot carried two: x27 and x28).
 *
 * This pass deletes the save and every restore of a register in x23–x28,
 * or of any FP register (`str dN`), whose only appearances in its function
 * are those lines. x19–x22 are left
 * alone: the method ABI parks `self` and parameters in them, and the
 * prologue pairs their saves with moves.
 *
 * Soundness:
 * - The prologue is the run between `stp x29, x30, [sp, #-16]!` and
 *   `mov x29, sp`; only a `str xN, [sp, #-16]!` there is a candidate.
 * - Every other line of the function that names xN or wN must be an
 *   `ldr xN, [sp], #16`, and there must be one per `ldp x29, x30` epilogue,
 *   so the pushes and pops stay balanced on every path.
 * - Dropping a push moves the caller's frame 16 bytes closer to x29, so a
 *   function that addresses anything at or above its own frame through x29
 *   (incoming stack arguments) is left unchanged. Locals sit below the
 *   saves and keep their x29 offsets.
 */

const SAVE_RE = /^str (x2[3-8]|d\d+), \[sp, #-16\]!$/;
const RESTORE_RE = /^ldr (x2[3-8]|d\d+), \[sp\], #16$/;
const X29_OFF_RE = /\[x29, #(-?\d+)\]|add x\d+, x29, #(\d+)/g;

const STP_FRAME = "stp x29, x30, [sp, #-16]!";
// Lines a prologue may hold between the frame-record push and `mov x29, sp`.
const PROLOGUE_OK_RE =
	/^(str (x(19|2[0-8])|d\d+), \[sp, #-16\]!|mov x(19|2[0-2]), x\d+|sub sp, sp, #\d+|\/\/.*)?$/;

/** The function spanning [p, end): `p` is its frame-record push. */
function prune_function(lines: string[], p: number, end: number): boolean {
	// Function entry only: the push must directly follow a label, alias or
	// directive (a raw block's own fp/lr push is not a prologue).
	let q = p - 1;
	while (q >= 0 && lines[q].trim() === "") q--;
	const before = q >= 0 ? lines[q].trim() : "";
	if (
		!before.endsWith(":") &&
		!/^[\w.$]+ = [\w.$]+$/.test(before) &&
		!before.startsWith(".globl")
	) {
		return false;
	}
	let frame = 0;
	let fp = -1;
	const saves = new Map<string, number>();
	for (let i = p + 1; i < end; i++) {
		const t = lines[i].trim();
		if (t === "mov x29, sp") {
			fp = i;
			break;
		}
		if (!PROLOGUE_OK_RE.test(t)) return false;
		const sm = SAVE_RE.exec(t);
		// A `sub sp` above a save (the init-struct area) would sit above the
		// saves, where dropping one moves it: only the plain shape folds.
		if (frame > 0 && t.startsWith("str ")) return false;
		if (sm) {
			if (saves.has(sm[1])) return false;
			saves.set(sm[1], i);
			continue;
		}
		const sub = /^sub sp, sp, #(\d+)$/.exec(t);
		if (sub) frame += Number(sub[1]);
	}
	if (fp < 0 || saves.size === 0) return false;
	// Anything addressed at or above the frame through x29 (stack args)
	// would shift: leave the function alone.
	let epilogues = 0;
	for (let i = fp + 1; i < end; i++) {
		const t = lines[i];
		if (t.trim() === "ldp x29, x30, [sp], #16") epilogues++;
		X29_OFF_RE.lastIndex = 0;
		let m: RegExpExecArray | null;
		while ((m = X29_OFF_RE.exec(t)) !== null) {
			const off = Number(m[1] ?? m[2]);
			if (off < 0 || off >= frame) return false;
		}
	}
	if (epilogues === 0) return false;

	let changed = false;
	for (const [reg, save_line] of saves) {
		const n = reg.slice(1);
		// An FP register is named in any width (b/h/s/d/q/v, and lanes).
		const name_re = new RegExp(reg[0] === "d" ? `\\b[bhsdqv]${n}\\b` : `\\b[xw]${n}\\b`);
		const restores: number[] = [];
		let other = false;
		for (let i = p; i < end && !other; i++) {
			if (i === save_line) continue;
			const t = lines[i].trim();
			if (!name_re.test(t)) continue;
			const rm = RESTORE_RE.exec(t);
			if (rm && rm[1] === reg && i > fp) restores.push(i);
			else other = true;
		}
		if (other || restores.length !== epilogues) continue;
		lines[save_line] = "";
		for (const r of restores) lines[r] = "";
		changed = true;
	}
	return changed;
}

export function elide_unused_saves(code: string): string {
	return join_lines(elide_unused_saves_lines(split_lines(code)));
}

/** elide_unused_saves over lines: returns `input` itself when nothing changed. */
export function elide_unused_saves_lines(input: string[]): string[] {
	const lines = input.slice();
	// A function runs from its frame-record push to the next one: nested
	// functions and closures flush after their parent's `ret` and open with
	// their own push, and one function may hold several `ret`s.
	const pushes: number[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (lines[i].trim() === STP_FRAME) pushes.push(i);
	}
	let any = false;
	for (let c = 0; c < pushes.length; c++) {
		const end = c + 1 < pushes.length ? pushes[c + 1] : lines.length;
		if (prune_function(lines, pushes[c], end)) any = true;
	}
	return any ? lines : input;
}
