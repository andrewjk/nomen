/**
 * Copies folded into their neighbour.
 *
 * Statement-at-a-time emission routes values through x0, which leaves two
 * shapes the coalescer does not fold, because the copied register is
 * redefined by the very next instruction or copied on by it:
 *
 *     mov x0, x19
 *     ldr x0, [x0, #208]     →   ldr x0, [x19, #208]
 *
 *     mov x0, x19
 *     ldp x0, x1, [x0, #8]   →   ldp x0, x1, [x19, #8]
 *
 *     mov x0, x19
 *     add x0, x0, #16        →   add x0, x19, #16
 *
 *     add x0, x22, #1
 *     mov x22, x0            →   add x22, x22, #1      (x0 dead after)
 *
 * Two neighbour folds ride along: an immediate add chain into one add
 * (`add x0, x19, #8` + `add x0, x0, #8` → `add x0, x19, #16`; the middle
 * value is overwritten unread), and a pop straight back into a push of
 * the same register (`ldr x0, [sp], #16` + `str x0, [sp, #-16]!` →
 * `ldr x0, [sp]`; same register value, same stack). A push that only
 * protects an address bump for a run of stores (`str x0, [sp, #-16]!`,
 * `add x0, x0, #8`, stores through `[x0, #o]`, `ldr x0, [sp], #16`)
 * folds the bump into the store offsets and drops all three.
 *
 * Soundness:
 * - Use of a copy: the second instruction is a pure definition of the
 *   whole of the copy's register (a `w` destination zeroes the upper
 *   half), so the copy has no other reader, and its reads of the copy
 *   become reads of the source. No write-back address.
 * - Retargeted result: the first instruction is a pure whole-register
 *   definition from a fixed list (its operands are read before the write,
 *   so they may name either register), the copy follows it directly, and
 *   the original register is dead after the copy on every path
 *   (asm_zero_branch's forward walk). Neither register is sp, x29 or x30.
 *
 * Kill-switch: `set_copy_fold_enabled(false)`.
 */

import { line_ends_straight_line } from "./asm_classify.ts";
import { dead_from, LABEL_RE, reg_probe } from "./asm_zero_branch.ts";

let copy_fold_on = true;

export function copy_fold_enabled(): boolean {
	return copy_fold_on;
}

export function set_copy_fold_enabled(enabled: boolean): void {
	copy_fold_on = enabled;
}

const MOV_RR_RE = /^mov (x\d+), (x\d+)$/;
const PURE_DEF_RE =
	/^(add|sub|mov|and|orr|eor|lsl|lsr|asr|mul|madd|msub|neg|mvn|sdiv|udiv|umulh|smulh|ldr|ldrb|ldrh|ldrsw|ldrsb|ldrsh|ubfx|sbfx) ([xw])(\d+), (.*)$/;

const PAIR_LOAD_RE = /^ldp (x\d+), (x\d+), \[(x\d+)((?:, #\d+)?)\]$/;

function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

const PUSH_RE = /^str x(\d+), \[sp, #-16\]!$/;
const POP_RE = /^ldr x(\d+), \[sp\], #16$/;
const ADD_IMM_RE = /^add x(\d+), (x\d+|sp), #(\d+)$/;
const STORE_VIA_RE = /^(str|strb|strh) ([xw])(\d+|zr), \[x(\d+)(?:, #(\d+))?\]$/;
const MOV_IMM_RE = /^mov [xw](\d+), #-?\d+$/;
// Lines that only read their register operands and leave memory alone
// apart from a plain store: nothing a retargeted result has to step over.
const READ_ONLY_RE = /^(?:cmp|cmn|tst|ccmp|ccmn|str|strb|strh) [^!]*$/;
const MAX_BETWEEN = 3;

/** An instruction line: not a label, a directive or a transfer of control. */
function plain(t: string): boolean {
	return t !== "" && !LABEL_RE.test(t) && !t.startsWith(".") && !line_ends_straight_line(t);
}

/** A pre- or post-indexed address also writes its base register. */
const writes_back = (operands: string): boolean => /\]!|\],/.test(operands);

const fixed = (n: string): boolean => n === "29" || n === "30" || n === "31";

/** copy_fold over lines: returns `input` itself when nothing changed. */
export function copy_fold_lines(input: string[]): string[] {
	if (!copy_fold_on) return input;
	const lines = input.slice();
	const labels = new Map<string, number>();
	const twice = new Set<string>();
	for (let i = 0; i < lines.length; i++) {
		const m = LABEL_RE.exec(code(lines[i]));
		if (!m) continue;
		if (labels.has(m[1])) twice.add(m[1]);
		labels.set(m[1], i);
	}
	for (const name of twice) labels.delete(name);
	const next_code = (from: number): number => {
		let j = from;
		while (j < lines.length && code(lines[j]) === "") j++;
		return j;
	};
	let changed = false;
	for (let i = 0; i < lines.length; i++) {
		const t = code(lines[i]);
		if (t === "") continue;
		const j = next_code(i + 1);
		if (j >= lines.length) break;
		const u = code(lines[j]);
		// mov xA, xB ; ldr xA, [xA, …]  →  ldr xA, [xB, …]
		const mv = MOV_RR_RE.exec(t);
		if (mv && mv[1] !== mv[2] && !fixed(mv[1].slice(1))) {
			const pair = PAIR_LOAD_RE.exec(u);
			if (pair && pair[3] === mv[1] && (pair[1] === mv[1] || pair[2] === mv[1])) {
				lines[i] = "";
				lines[j] = `ldp ${pair[1]}, ${pair[2]}, [${mv[2]}${pair[4]}]`;
				changed = true;
				continue;
			}
			const use = PURE_DEF_RE.exec(u);
			if (use && `x${use[3]}` === mv[1] && !writes_back(use[4])) {
				const from = mv[2].slice(1);
				const names = new RegExp(`\\b([xw])${use[3]}\\b`, "g");
				if (names.test(use[4])) {
					lines[i] = "";
					lines[j] = `${use[1]} ${use[2]}${use[3]}, ${use[4].replace(names, `$1${from}`)}`;
					changed = true;
					continue;
				}
			}
		}
		// add xA, xB, #a ; add xA, xA, #b  →  add xA, xB, #(a+b)
		const a1 = ADD_IMM_RE.exec(t);
		if (a1 && !fixed(a1[1])) {
			const a2 = ADD_IMM_RE.exec(u);
			if (a2 && a2[1] === a1[1] && a2[2] === `x${a1[1]}`) {
				const sum = Number(a1[3]) + Number(a2[3]);
				if (sum < 4096) {
					lines[i] = "";
					lines[j] = `add x${a1[1]}, ${a1[2]}, #${sum}`;
					changed = true;
					continue;
				}
			}
		}
		// ldr xA, [sp], #16 ; str xA, [sp, #-16]!  →  ldr xA, [sp]
		const popped = POP_RE.exec(t);
		if (popped) {
			const repush = PUSH_RE.exec(u);
			if (repush && repush[1] === popped[1]) {
				lines[i] = "";
				lines[j] = `ldr x${popped[1]}, [sp]`;
				changed = true;
				continue;
			}
		}
		// str xA, [sp, #-16]! … ldr xA, [sp], #16  →  (nothing)
		const push = PUSH_RE.exec(t);
		// str xA, [sp, #-16]! ; ldr xA, [sp]  →  the push alone
		if (push && u === `ldr x${push[1]}, [sp]`) {
			lines[j] = "";
			changed = true;
			continue;
		}
		// str xA, [sp, #-16]! ; add xA, xA, #k ; stores via [xA, #o] ;
		// ldr xA, [sp], #16  →  the stores at [xA, #o+k]
		const bump = push ? ADD_IMM_RE.exec(u) : null;
		if (push && bump && bump[1] === push[1] && bump[2] === `x${push[1]}`) {
			const k = Number(bump[3]);
			const stores: number[] = [];
			let m = next_code(j + 1);
			let pop_at = -1;
			while (m < lines.length && stores.length <= 8) {
				const v = code(lines[m]);
				const pop = POP_RE.exec(v);
				if (pop && pop[1] === push[1]) {
					pop_at = m;
					break;
				}
				const st = STORE_VIA_RE.exec(v);
				if (st && st[4] === push[1] && st[3] !== push[1]) {
					const size = st[1] === "strb" ? 1 : st[1] === "strh" ? 2 : st[2] === "x" ? 8 : 4;
					const off = Number(st[5] ?? "0") + k;
					if (off % size !== 0 || off / size >= 4096) break;
					stores.push(m);
					m = next_code(m + 1);
					continue;
				}
				const imm = MOV_IMM_RE.exec(v);
				if (imm && imm[1] !== push[1]) {
					m = next_code(m + 1);
					continue;
				}
				break;
			}
			if (pop_at >= 0) {
				for (const s of stores) {
					const st = STORE_VIA_RE.exec(code(lines[s]))!;
					const off = Number(st[5] ?? "0") + k;
					lines[s] = `${st[1]} ${st[2]}${st[3]}, [x${st[4]}, #${off}]`;
				}
				lines[i] = "";
				lines[j] = "";
				lines[pop_at] = "";
				changed = true;
				continue;
			}
		}
		if (push) {
			const names = new RegExp(`\\b[xw]${push[1]}\\b`);
			let k = j;
			for (let seen = 0; seen < MAX_BETWEEN + 2 && k < lines.length; k = next_code(k + 1), seen++) {
				const v = code(lines[k]);
				const pop = POP_RE.exec(v);
				if (pop && pop[1] === push[1]) {
					lines[i] = "";
					lines[k] = "";
					changed = true;
					break;
				}
				if (!plain(v) || names.test(v) || /\bsp\b/.test(v)) break;
			}
			continue;
		}
		// OP xD, … ; (readers of xD) ; mov xR, xD  →  OP xR, …   (xD dead after)
		const def = PURE_DEF_RE.exec(t);
		if (!def || writes_back(def[4]) || fixed(def[3])) continue;
		// A 32-bit definition zero-extends; `mov xR, xD` copies all 64 bits
		// of that, and so does the same definition into wR.
		if (def[1] === "mov" && def[2] === "w") continue;
		const d_names = new RegExp(`\\b([xw])${def[3]}\\b`, "g");
		const between: number[] = [];
		let k = j;
		let to = "";
		while (k < lines.length && between.length <= MAX_BETWEEN) {
			const v = code(lines[k]);
			const copy = MOV_RR_RE.exec(v);
			if (copy && copy[2] === `x${def[3]}` && copy[1] !== copy[2]) {
				to = copy[1].slice(1);
				break;
			}
			// A line in between may only read the result: `cmp`, a store.
			if (!READ_ONLY_RE.test(v)) break;
			between.push(k);
			k = next_code(k + 1);
		}
		if (to === "" || fixed(to)) continue;
		const r_names = new RegExp(`\\b[xw]${to}\\b`);
		if (between.some((b) => r_names.test(code(lines[b])))) continue;
		if (!dead_from(lines, labels, k + 1, reg_probe(`x${def[3]}`), 0)) continue;
		lines[i] = `${def[1]} ${def[2]}${to}, ${def[4]}`;
		for (const b of between) lines[b] = code(lines[b]).replace(d_names, `$1${to}`);
		lines[k] = "";
		changed = true;
	}
	return changed ? lines : input;
}
