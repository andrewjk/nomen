/**
 * Paired callee-saved register saves.
 *
 * The prologue pushes each callee-saved register on its own
 * (`str xN, [sp, #-16]!`) and every epilogue pops each one back
 * (`ldr xN, [sp], #16`). Two neighbouring pushes of the same register class
 * become one `stp xB, xA, [sp, #-32]!`, and the two pops that undo them one
 * `ldp xB, xA, [sp], #32`: one instruction instead of two on entry and on
 * every return.
 *
 * The pair keeps the 32 bytes the two pushes took, so sp is where it was
 * after them and nothing else moves — not the frame, not an incoming stack
 * argument read off sp later in the prologue. Only the two registers' own
 * save slots change place, and nothing but their push and pops addresses
 * those.
 *
 * Soundness:
 * - The prologue is the run between `stp x29, x30, [sp, #-16]!` and
 *   `mov x29, sp`; its pushes, in order, are the save list.
 * - Each epilogue (`ldp x29, x30, [sp], #16`) must be preceded by exactly
 *   that list popped in reverse, as consecutive lines. A function where any
 *   epilogue differs is left alone.
 * - Two pushes pair only when they are consecutive lines (a `mov x19, x0`
 *   between them keeps them apart), which makes their pops consecutive too.
 *
 * Runs last, after the unused-save elision, so every earlier pass still
 * sees one push per line. Kill-switch: `set_pair_saves_enabled(false)`.
 */

let pair_saves_on = true;

export function pair_saves_enabled(): boolean {
	return pair_saves_on;
}

export function set_pair_saves_enabled(enabled: boolean): void {
	pair_saves_on = enabled;
}

const STP_FRAME = "stp x29, x30, [sp, #-16]!";
const LDP_FRAME = "ldp x29, x30, [sp], #16";
const PUSH_RE = /^str ([xd]\d+), \[sp, #-16\]!$/;
const POP_RE = /^ldr ([xd]\d+), \[sp\], #16$/;

function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

function pair_function(lines: string[], start: number, end: number): boolean {
	let body = -1;
	for (let i = start + 1; i < end && i < start + 48; i++) {
		if (code(lines[i]) === "mov x29, sp") {
			body = i;
			break;
		}
	}
	if (body < 0) return false;
	const pushes: { line: number; reg: string }[] = [];
	for (let i = start + 1; i < body; i++) {
		const m = PUSH_RE.exec(code(lines[i]));
		if (m) pushes.push({ line: i, reg: m[1] });
	}
	if (pushes.length < 2) return false;
	// Every epilogue pops the whole list, last pushed first.
	const epilogues: number[][] = [];
	for (let e = body + 1; e < end; e++) {
		if (code(lines[e]) !== LDP_FRAME) continue;
		const pops: number[] = [];
		let j = e - 1;
		while (j > body && pops.length < pushes.length) {
			const t = code(lines[j]);
			if (t === "") {
				j--;
				continue;
			}
			const m = POP_RE.exec(t);
			if (!m || m[1] !== pushes[pops.length].reg) return false;
			pops.push(j);
			j--;
		}
		if (pops.length !== pushes.length) return false;
		epilogues.push(pops);
	}
	if (epilogues.length === 0) return false;
	let changed = false;
	for (let k = 0; k + 1 < pushes.length; k++) {
		const a = pushes[k];
		const b = pushes[k + 1];
		if (a.reg[0] !== b.reg[0]) continue;
		let apart = false;
		for (let i = a.line + 1; i < b.line; i++) if (code(lines[i]) !== "") apart = true;
		if (apart) continue;
		for (const pops of epilogues) {
			for (let i = pops[k + 1] + 1; i < pops[k]; i++) if (code(lines[i]) !== "") apart = true;
		}
		if (apart) continue;
		lines[a.line] = `stp ${b.reg}, ${a.reg}, [sp, #-32]!`;
		lines[b.line] = "";
		for (const pops of epilogues) {
			// pops[k + 1] is the earlier line: b comes back first.
			lines[pops[k + 1]] = `ldp ${b.reg}, ${a.reg}, [sp], #32`;
			lines[pops[k]] = "";
		}
		changed = true;
		k++;
	}
	return changed;
}

/** pair_saves over lines: returns `input` itself when nothing changed. */
export function pair_saves_lines(input: string[]): string[] {
	if (!pair_saves_on) return input;
	const lines = input.slice();
	const entries: number[] = [];
	for (let i = 0; i < lines.length; i++) if (code(lines[i]) === STP_FRAME) entries.push(i);
	let any = false;
	for (let c = 0; c < entries.length; c++) {
		const end = c + 1 < entries.length ? entries[c + 1] : lines.length;
		if (pair_function(lines, entries[c], end)) any = true;
	}
	return any ? lines : input;
}
