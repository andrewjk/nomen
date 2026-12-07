/**
 * Slot-reload pushes.
 *
 * Statement-at-a-time emission keeps a receiver alive across a call by
 * pushing it, even when the value was just reloaded from a frame slot that
 * still holds it when the pop runs:
 *
 *     ldr x0, [x29, #16]       ; &node (the sret pointer's home)
 *     str x0, [sp, #-16]!      ; keep it across the allocation
 *     mov x0, #32
 *     bl _malloc
 *     ...
 *     ldr x0, [sp], #16        →   ldr x0, [x29, #16]
 *     str x2, [x0, #8]
 *
 * The push goes and the pop becomes a reload of the slot, when the region
 * between them is straight-line (calls allowed), balanced, touches `sp`
 * only through nested push/pop pairs (and plain `[sp]` reads/writes of
 * a nested push's slot), and never stores to the slot — and
 * the function never takes a frame address at or below the slot (a callee
 * or a pointer store could then write it). The reload left before the push
 * stays; later dead-load passes drop it when nothing reads it.
 */

let slot_push_on = true;

export function set_slot_push_enabled(enabled: boolean): void {
	slot_push_on = enabled;
}

const PUSH_RE = /^str (x\d+), \[sp, #-16\]!$/;
const POP_RE = /^ldr (x\d+), \[sp\], #16$/;
const SLOT_LOAD_RE = /^ldr (x\d+), \[x29, #(\d+)\]$/;
const FRAME_STORE_RE = /^(?:str|strb|strh|stur|stp)\s.*\[x29, #(\d+)\]/;
const FRAME_ADDR_RE = /^add x\d+, x29, #(\d+)$/;
const TOP_ACCESS_RE = /^(?:ldr|str) x\d+, \[sp\]$/;
const PROLOGUE = "mov x29, sp";
const MAX_REGION = 200;

function code_of(line: string): string {
	const t = line.trim();
	const c = t.indexOf("//");
	return c < 0 ? t : t.slice(0, c).trim();
}

function is_branch(op: string): boolean {
	return (
		op === "b" ||
		op.startsWith("b.") ||
		op === "br" ||
		op === "ret" ||
		op === "cbz" ||
		op === "cbnz" ||
		op === "tbz" ||
		op === "tbnz"
	);
}

export function rewrite_slot_pushes_lines(input: string[]): string[] {
	if (!slot_push_on) return input;
	const lines = input.slice();
	const codes = lines.map(code_of);
	// Lowest frame address the enclosing function takes, per line (by
	// prologue span).
	const min_addr: number[] = new Array(lines.length);
	let start = 0;
	const fill = (from: number, to: number): void => {
		let lo = Infinity;
		for (let k = from; k < to; k++) {
			const m = FRAME_ADDR_RE.exec(codes[k]);
			if (m) lo = Math.min(lo, Number(m[1]));
		}
		for (let k = from; k < to; k++) min_addr[k] = lo;
	};
	for (let k = 0; k < lines.length; k++) {
		if (codes[k] === PROLOGUE && k > start) {
			fill(start, k);
			start = k;
		}
	}
	fill(start, lines.length);

	let changed = false;
	for (let i = 0; i < lines.length; i++) {
		const push = PUSH_RE.exec(codes[i]);
		if (!push) continue;
		let p = i - 1;
		while (p >= 0 && codes[p] === "") p--;
		if (p < 0) continue;
		const load = SLOT_LOAD_RE.exec(codes[p]);
		if (!load || load[1] !== push[1]) continue;
		const slot = Number(load[2]);
		if (min_addr[i] <= slot) continue;
		let depth = 1;
		let pop_at = -1;
		for (let k = i + 1; k < lines.length && k - i < MAX_REGION; k++) {
			const c = codes[k];
			if (c === "") continue;
			if (c.endsWith(":")) break;
			if (c.startsWith(".")) continue;
			if (PUSH_RE.test(c)) {
				depth++;
				continue;
			}
			if (POP_RE.test(c)) {
				depth--;
				if (depth === 0) {
					pop_at = k;
					break;
				}
				continue;
			}
			const sp = c.indexOf(" ");
			const op = sp < 0 ? c : c.slice(0, sp);
			if (is_branch(op)) break;
			// A plain `[sp]` access under a nested push reaches that push's
			// slot, not ours; anything else naming sp ends the scan.
			if (/\bsp\b/.test(c) && !(depth >= 2 && TOP_ACCESS_RE.test(c))) break;
			const st = FRAME_STORE_RE.exec(c);
			if (st) {
				const off = Number(st[1]);
				if (off <= slot + 7 && off + 16 > slot) break;
			}
		}
		if (pop_at < 0) continue;
		const pop = POP_RE.exec(codes[pop_at])!;
		lines[i] = "";
		codes[i] = "";
		lines[pop_at] = `ldr ${pop[1]}, [x29, #${slot}]`;
		codes[pop_at] = lines[pop_at];
		changed = true;
	}
	return changed ? lines : input;
}
