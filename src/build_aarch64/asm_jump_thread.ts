/**
 * Jump threading and jump cleanup.
 *
 * Structured lowering chains jumps: an `if` arm that ends a loop iteration
 * emits `b Lend_N` over an `else` arm that is just `b L.end_while_M`:
 *
 *     b.lt Lelse_167          // condition false → else
 *     add x24, x24, #1
 *     b Lend_167
 *   Lelse_167:
 *     b L.end_while_47
 *   Lend_167:
 *
 * Three rewrites, iterated to a fixpoint:
 *
 * 1. Threading — a branch (`b`, `b.cond`, `cbz`, `cbnz`) whose target label
 *    is followed (blank lines and other labels aside) by `b X` jumps to X
 *    directly. The chain is followed transitively; a cycle stops it.
 * 2. Unreachable code — instructions after an unconditional `b` (or `ret`)
 *    up to the next label or directive cannot run and go. Anything else
 *    (data like `k: .double 1.5`, `sym = other`, directives) stops the
 *    sweep.
 * 3. Jump to next — `b L` where L is in the label run right after it goes.
 *
 * Dead labels left behind are removed by asm_dead_labels, which runs right
 * after this pass.
 *
 * Range: threading can move a conditional branch's target further away;
 * a retarget is skipped when the new target is more than MAX_DISTANCE lines
 * away (`b.cond`/`cb*` reach ±1 MiB). `tbz`/`tbnz` (±32 KiB) never move.
 *
 * Kill switch: `set_jump_thread_enabled(false)` returns the text unchanged.
 */

let jump_thread_on = true;

export function jump_thread_enabled(): boolean {
	return jump_thread_on;
}

export function set_jump_thread_enabled(enabled: boolean): void {
	jump_thread_on = enabled;
}

const MAX_DISTANCE = 20000;

const LABEL_RE = /^([A-Za-z_.$][\w.$]*|\d+):$/;
const B_RE = /^b ([A-Za-z_.$][\w.$]*)$/;
const COND_B_RE = /^(b\.\w+) ([A-Za-z_.$][\w.$]*)$/;
const CB_RE = /^(cbz|cbnz) ([wx]\d+), ([A-Za-z_.$][\w.$]*)$/;

/** An instruction line: a mnemonic first (`solar_mass: .double …` data
 *  and `sym = other` assignments are not). */
const INSTR_RE = /^[a-z][a-z0-9.]*(?:\s|$)/;

const skip = (t: string): boolean => t === "" || t.startsWith("//");

export function thread_jumps_lines(input: string[]): string[] {
	if (!jump_thread_on) return input;
	let out = input;
	for (let round = 0; round < 8; round++) {
		const next = thread_round(out);
		if (next === out) break;
		out = next;
	}
	return out;
}

function thread_round(input: string[]): string[] {
	const label_line = new Map<string, number>();
	const dup = new Set<string>();
	for (let i = 0; i < input.length; i++) {
		const m = LABEL_RE.exec(input[i].trim());
		if (!m) continue;
		if (label_line.has(m[1])) dup.add(m[1]);
		label_line.set(m[1], i);
	}
	// The label's jump-through target: the `b X` that follows it.
	const hop = (label: string): string | null => {
		if (dup.has(label)) return null;
		const at = label_line.get(label);
		if (at === undefined) return null;
		for (let k = at + 1; k < input.length; k++) {
			const t = input[k].trim();
			if (skip(t) || LABEL_RE.test(t)) continue;
			const b = B_RE.exec(t);
			return b ? b[1] : null;
		}
		return null;
	};
	const resolve = (label: string): string => {
		const seen = new Set<string>([label]);
		let cur = label;
		for (;;) {
			const nx = hop(cur);
			if (nx === null || seen.has(nx) || !label_line.has(nx) || dup.has(nx)) return cur;
			seen.add(nx);
			cur = nx;
		}
	};
	const w = input.slice();
	let changed = false;
	const set = (i: number, v: string): void => {
		if (w[i] === v) return;
		w[i] = v;
		changed = true;
	};
	for (let i = 0; i < w.length; i++) {
		const t = w[i].trim();
		let target: string | null = null;
		let make: ((x: string) => string) | null = null;
		const b = B_RE.exec(t);
		const c = b ? null : COND_B_RE.exec(t);
		const z = b || c ? null : CB_RE.exec(t);
		if (b) {
			target = b[1];
			make = (x) => `b ${x}`;
		} else if (c) {
			target = c[2];
			make = (x) => `${c[1]} ${x}`;
		} else if (z) {
			target = z[3];
			make = (x) => `${z[1]} ${z[2]}, ${x}`;
		}
		if (target === null || make === null || !label_line.has(target) || dup.has(target)) continue;
		const final = resolve(target);
		if (final === target) continue;
		if (Math.abs(label_line.get(final)! - i) > MAX_DISTANCE) continue;
		set(i, make(final));
	}
	// Unreachable code after an unconditional transfer, and jumps to the
	// label run that follows. A computed branch (`br`) could land between
	// labels (a jump table), so its presence turns the sweep off.
	const computed = w.some((l) => /^br\b/.test(l.trim()));
	for (let i = 0; i < w.length; i++) {
		const t = w[i].trim();
		const b = B_RE.exec(t);
		if (!b && t !== "ret") continue;
		let k = i + 1;
		for (; k < w.length; k++) {
			const u = w[k].trim();
			if (skip(u)) continue;
			if (LABEL_RE.test(u) || !INSTR_RE.test(u) || u.includes(" = ")) break;
			if (computed) break;
			set(k, "");
		}
		if (!b) continue;
		for (let q = k; q < w.length; q++) {
			const u = w[q].trim();
			if (skip(u)) continue;
			const lm = LABEL_RE.exec(u);
			if (!lm) break;
			if (lm[1] === b[1]) {
				set(i, "");
				break;
			}
		}
	}
	return changed ? w : input;
}
