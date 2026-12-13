/**
 * Dead local areas in functions that make calls.
 *
 * The prologue reserves a local area (`sub sp, sp, #N`) sized for every
 * frame slot the function had before the slot passes ran. Once those passes
 * have moved every slot into a register, nothing addresses the area, but
 * the `sub` and each epilogue's `add sp, sp, #N` stay. drop_leaf_frames
 * removes the whole frame of a call-free function; a function that calls
 * keeps its frame record and callee-saved pushes, and only the area goes:
 *
 *     stp x29, x30, [sp, #-16]!          stp x29, x30, [sp, #-16]!
 *     str x19, [sp, #-16]!               str x19, [sp, #-16]!
 *     sub sp, sp, #64             →      mov x29, sp
 *     mov x29, sp                        …
 *     …                                  ldr x19, [sp], #16
 *     add sp, sp, #64                    ldp x29, x30, [sp], #16
 *     ldr x19, [sp], #16                 ret
 *     ldp x29, x30, [sp], #16
 *     ret
 *
 * Every address the body forms is then N bytes lower, which is only sound
 * when nothing reaches into the area (or past it, to the saves and the
 * incoming stack arguments). So:
 * - The prologue (from the frame push to `mov x29, sp`, no label) holds
 *   only callee-saved pushes, register moves and exactly one
 *   `sub sp, sp, #N` (N a multiple of 16).
 * - Each epilogue (`ldp x29, x30, [sp], #16`) is preceded by its restore
 *   pops, and the nearest non-pop line before those is `add sp, sp, #N`.
 *   Every `ret` comes straight after an epilogue.
 * - Outside those lines, x29 (and fp/w29) appears nowhere, and sp only in
 *   writeback pushes and pops (`[sp, #-K]!`, `[sp], #K`) and immediate
 *   `add`/`sub sp, sp, #K` (outgoing-argument pushes and their release):
 *   all relative to the current sp, none to the frame. Any other sp use
 *   (`[sp]`, `[sp, #K]`, `mov xK, sp`, `add xK, sp, …`) refuses.
 *
 * `mov x29, sp` stays, so a callee's frame chain is unchanged. Runs after
 * the slot passes and dead-slot elimination (they empty the area), next to
 * drop_leaf_frames. Kill-switch: `set_dead_frame_drop_enabled(false)`.
 */

let dead_frame_on = true;

export function dead_frame_drop_enabled(): boolean {
	return dead_frame_on;
}

export function set_dead_frame_drop_enabled(enabled: boolean): void {
	dead_frame_on = enabled;
}

const STP_FRAME = "stp x29, x30, [sp, #-16]!";
const LDP_FRAME = "ldp x29, x30, [sp], #16";
const CALLEE = "(?:x19|x2[0-8]|d(?:[89]|1[0-5]))";
const PUSH_RE = new RegExp(
	`^(?:str ${CALLEE}, \\[sp, #-16\\]!|stp ${CALLEE}, ${CALLEE}, \\[sp, #-(?:16|32)\\]!)$`,
);
const POP_RE = new RegExp(
	`^(?:ldr ${CALLEE}, \\[sp\\], #16|ldp ${CALLEE}, ${CALLEE}, \\[sp\\], #(?:16|32))$`,
);
const SUB_RE = /^sub sp, sp, #(\d+)$/;
const ADD_RE = /^add sp, sp, #(\d+)$/;
// sp uses that are relative to the current sp only.
const SP_WRITEBACK_RE = /^(?:str|stp|ldr|ldp)[a-z]* [^[]*\[sp(?:, #-\d+\]!|\], #\d+)$/;
const SP_ADJUST_RE = /^(?:add|sub) sp, sp, #\d+$/;

function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

function drop_area(lines: string[], start: number, end: number): boolean {
	let fp = -1;
	for (let i = start + 1; i < end; i++) {
		const t = code(lines[i]);
		if (t === "mov x29, sp") {
			fp = i;
			break;
		}
		if (/^[\w.$]+:/.test(t)) return false;
	}
	if (fp < 0) return false;
	let sub = -1;
	let size = 0;
	for (let i = start + 1; i < fp; i++) {
		const t = code(lines[i]);
		if (t === "" || PUSH_RE.test(t) || /^mov x\d+, x\d+$/.test(t)) continue;
		const m = SUB_RE.exec(t);
		if (!m || sub >= 0) return false;
		sub = i;
		size = Number(m[1]);
	}
	if (sub < 0 || size === 0 || size % 16 !== 0) return false;
	const drop = new Set<number>([sub]);
	const frame_lines = new Set<number>([start, fp]);
	let epilogues = 0;
	for (let i = fp + 1; i < end; i++) {
		if (code(lines[i]) !== LDP_FRAME) continue;
		epilogues++;
		frame_lines.add(i);
		let k = i - 1;
		while (k > fp && (code(lines[k]) === "" || POP_RE.test(code(lines[k])))) {
			if (code(lines[k]) !== "") frame_lines.add(k);
			k--;
		}
		const m = k > fp ? ADD_RE.exec(code(lines[k])) : null;
		if (!m || Number(m[1]) !== size) return false;
		drop.add(k);
	}
	if (epilogues === 0) return false;
	for (let i = fp + 1; i < end; i++) {
		if (code(lines[i]) !== "ret") continue;
		let k = i - 1;
		while (k > fp && code(lines[k]) === "") k--;
		if (code(lines[k]) !== LDP_FRAME) return false;
	}
	for (let i = start; i < end; i++) {
		if (drop.has(i) || frame_lines.has(i)) continue;
		const t = code(lines[i]);
		if (t === "") continue;
		if (i < fp && PUSH_RE.test(t)) continue;
		if (/\b(x29|w29|fp)\b/.test(t)) return false;
		if (/\b(sp|wsp)\b/.test(t) && !SP_WRITEBACK_RE.test(t) && !SP_ADJUST_RE.test(t)) return false;
	}
	for (const i of drop) lines[i] = "";
	return true;
}

/** drop_area over every function entry: returns `input` when nothing changed. */
export function drop_dead_frames_lines(input: string[]): string[] {
	if (!dead_frame_on) return input;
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
	let any = false;
	for (let c = 0; c < entries.length; c++) {
		const end = function_end(
			lines,
			entries[c],
			c + 1 < entries.length ? entries[c + 1] : lines.length,
		);
		if (drop_area(lines, entries[c], end)) any = true;
	}
	return any ? lines : input;
}

const LABEL_DEF_RE = /^([\w.$]+):/;
const EXIT_RE = /^(ret|br x\d+|b [\w.$]+)$/;

/**
 * Where the function starting at `start` ends: at a section switch, or at an
 * alignment directive that begins the next function. A function's own body
 * can hold one too (a literal string jumped over: `b Lend; Lfmt: .asciz …;
 * .p2align 2; Lend:`), so an alignment only ends it when the code before it
 * cannot fall through (an exit, or data after one) and nothing before it
 * branches to the label that follows. Ending too late is safe — the extra
 * lines only make drop_area refuse — ending too early is not (an epilogue
 * past the cut would keep its `add sp`).
 */
function function_end(lines: string[], start: number, limit: number): number {
	let last = "";
	for (let k = start + 1; k < limit; k++) {
		const t = code(lines[k]);
		if (t === "") continue;
		if (t.startsWith(".data") || t.startsWith(".text") || t.startsWith(".section")) return k;
		if (t.startsWith(".p2align")) {
			if (!EXIT_RE.test(last)) continue;
			let n = k + 1;
			while (n < limit && code(lines[n]) === "") n++;
			const m = n < limit ? LABEL_DEF_RE.exec(code(lines[n])) : null;
			if (!m) continue;
			const target = new RegExp(`[\\s,]${m[1].replace(/[.$]/g, "\\$&")}$`);
			let branched = false;
			// (A call names a function, never a label of this one.)
			for (let j = start + 1; j < k; j++) {
				const tj = code(lines[j]);
				if (!tj.startsWith("bl ") && target.test(tj)) branched = true;
			}
			if (!branched) return k;
			continue;
		}
		// Data inside the body (`Lfmt: .asciz "%s"`) keeps the last exit.
		if (LABEL_DEF_RE.test(t) && /:\s*\./.test(t)) continue;
		last = t;
	}
	return limit;
}
