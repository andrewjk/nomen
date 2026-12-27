import { ends_straight_line, is_directive } from "./asm_classify.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * FP store-to-reload forwarding through a spare register.
 *
 * nbody's unrolled `advance` updates body j's velocity in pair (i, j),
 * stores it, overwrites the register, and loads it back in pair (i+1, j):
 *
 *     str q0, [x0, #224]              str q0, [x0, #224]
 *     …                               mov v18.16b, v0.16b
 *     fmul v0.2d, …              →    …
 *     ldr q0, [x15, #224]             mov v0.16b, v18.16b
 *
 * The reload waits on store-to-load forwarding, on the chain that carries
 * one step into the next; the copy does not. (x15 is a copy of x0: bases
 * resolve to a root register and an offset through `mov`/`add #k`.)
 *
 * Straight-line only. Labels, branches, calls and unparsed lines forget
 * every cell. A store to (root, offset, size) forgets the overlapping
 * cells of its root and every cell of any other root (two roots may
 * alias); stores of other shapes (pairs, register offsets, atomics)
 * forget everything. A d/q load of exactly a remembered cell is forwarded.
 *
 * The value register itself is used when nothing writes it between the
 * store and the reload. Otherwise a spare holds it: a caller-saved FP
 * register (d16–d31, d2–d7) named nowhere from the store to the reload,
 * whose next mention after the reload is a full write before any label,
 * branch or call, or that reaches `ret` unnamed. The FP liveness model
 * does not see `v`/`q` operands, so this linear check stands in for it.
 */

const SPARES = [...Array.from({ length: 16 }, (_, i) => 31 - i), 7, 6, 5, 4, 3, 2];
const MEM_RE = /^(str|stur|ldr|ldur) ([dq])(\d+), \[(x\d+)(?:, #(-?\d+))?\]$/;
const STORE_OPS = new Set(["str", "stur", "stp", "strb", "strh", "sturb", "sturh", "stnp"]);
const NO_DEF_OPS = new Set([...STORE_OPS, "cmp", "cmn", "tst", "ccmp", "ccmn", "fcmp", "fcmpe"]);
const FP_RE = /\b[bhsdqv](\d+)\b/g;

const strip = (t: string): string => {
	const c = t.indexOf("//");
	return (c < 0 ? t : t.slice(0, c)).trim();
};

function fp_nums(t: string): number[] {
	const out: number[] = [];
	for (const m of t.matchAll(FP_RE)) out.push(Number(m[1]));
	return out;
}

/** The FP register a line fully writes (its first operand), or null. Lane
 *  writes (`mov v1.d[1], …`, `ins`) and paired loads don't count. */
function full_fp_def(t: string): number | null {
	const sp = t.indexOf(" ");
	if (sp < 0) return null;
	const op = t.slice(0, sp);
	if (NO_DEF_OPS.has(op) || op === "ins" || op === "ldp" || op.startsWith("ld1")) return null;
	const first = t
		.slice(sp + 1)
		.split(",")[0]
		.trim();
	const m = /^([bhsdq])(\d+)$|^v(\d+)\.(2d|4s|16b|8h|2s|4h|8b)$/.exec(first);
	if (!m) return null;
	return Number(m[2] ?? m[3]);
}

function reads_fp(t: string, n: number): boolean {
	const sp = t.indexOf(" ");
	const op = t.slice(0, sp);
	const ops = t.slice(sp + 1).split(",");
	const start = NO_DEF_OPS.has(op) ? 0 : 1;
	return fp_nums(ops.slice(start).join(",")).includes(n);
}

export function x_defs(t: string): number[] {
	const sp = t.indexOf(" ");
	if (sp < 0) return [];
	const op = t.slice(0, sp);
	const out: number[] = [];
	if (!NO_DEF_OPS.has(op)) {
		const first = t
			.slice(sp + 1)
			.split(",")[0]
			.trim();
		const m = /^[xw](\d+)$/.exec(first);
		if (m) out.push(Number(m[1]));
		if (op === "ldp") {
			const second =
				t
					.slice(sp + 1)
					.split(",")[1]
					?.trim() ?? "";
			const m2 = /^[xw](\d+)$/.exec(second);
			if (m2) out.push(Number(m2[1]));
		}
	}
	// Write-back addressing updates the base.
	const wb = /\[x(\d+)(?:, #-?\d+)?\]!|\[x(\d+)\], #-?\d+/.exec(t);
	if (wb) out.push(Number(wb[1] ?? wb[2]));
	return out;
}

interface Cell {
	root: string;
	off: number;
	size: number;
	reg: number;
	line: number;
}

/** Whether spare `t` may carry a value from line `s` to line `l`. */
function spare_free(lines: string[], s: number, l: number, t: number): boolean {
	for (let j = s; j <= l; j++) if (fp_nums(strip(lines[j])).includes(t)) return false;
	for (let j = l + 1; j < lines.length; j++) {
		const x = strip(lines[j]);
		if (!x || is_directive(x)) continue;
		if (/^[\w.$]+:$/.test(x)) return false;
		const op = x.split(/\s/)[0];
		if (op === "ret") return true;
		if (ends_straight_line(op)) return false;
		if (fp_nums(x).includes(t)) return full_fp_def(x) === t && !reads_fp(x, t);
	}
	return false;
}

function forward_chunk(lines: string[]): boolean {
	let version = new Map<number, number>();
	let roots = new Map<number, [string, number]>();
	let cells: Cell[] = [];
	let changed = false;
	const used_spares = new Map<number, number>(); // spare -> last line it is busy
	const ver = (n: number): number => version.get(n) ?? 0;
	const root_of = (n: number): [string, number] => roots.get(n) ?? [`x${n}@${ver(n)}`, 0];
	const reset = (): void => {
		cells = [];
	};
	for (let i = 0; i < lines.length; i++) {
		const t = strip(lines[i]);
		if (!t || is_directive(t)) continue;
		if (/^[\w.$]+:$/.test(t)) {
			reset();
			continue;
		}
		const op = t.split(/\s/)[0];
		if (ends_straight_line(op) || !parse_asm_instruction_shared(t, i + 1)) {
			reset();
			if (op === "bl" || op === "blr") {
				version = new Map(Array.from({ length: 31 }, (_, k) => [k, ver(k) + 1]));
				roots = new Map();
			}
			continue;
		}
		const m = MEM_RE.exec(t);
		if (m) {
			const [, mop, w, regs, base, offs] = m;
			const [root, base_off] = root_of(Number(base.slice(1)));
			const off = base_off + Number(offs ?? 0);
			const size = w === "d" ? 8 : 16;
			const reg = Number(regs);
			if (mop === "str" || mop === "stur") {
				cells = cells.filter(
					(c) => c.root === root && (c.off + c.size <= off || off + size <= c.off),
				);
				cells.push({ root, off, size, reg, line: i });
				continue;
			}
			const c = cells.find((x) => x.root === root && x.off === off && x.size === size);
			if (c) {
				let src: number | null = null;
				let intact = true;
				for (let j = c.line + 1; j < i; j++) {
					for (const part of strip(lines[j]).split("\n")) {
						if (fp_written(part.trim()).includes(c.reg)) intact = false;
					}
				}
				if (intact) src = c.reg;
				else {
					for (const sp of SPARES) {
						const busy = used_spares.get(sp);
						if (busy !== undefined && busy >= c.line) continue;
						if (!spare_free(lines, c.line, i, sp)) continue;
						src = sp;
						used_spares.set(sp, i);
						const copy = w === "d" ? `fmov d${sp}, d${c.reg}` : `mov v${sp}.16b, v${c.reg}.16b`;
						lines[c.line] = `${strip(lines[c.line])}\n${copy}`;
						break;
					}
				}
				if (src !== null) {
					lines[i] = w === "d" ? `fmov d${reg}, d${src}` : `mov v${reg}.16b, v${src}.16b`;
					if (src === reg) lines[i] = "";
					changed = true;
					// The cell now lives in the load's register too.
					cells = cells.filter((x) => x !== c);
					cells.push({ root, off, size, reg, line: i });
					// Later writes of the load register must not be seen as the cell.
				}
			}
			// The loaded register is redefined: cells holding it stay valid
			// (they name memory, and a spare copy is taken at the store).
			for (const d of x_defs(t)) bump(d);
			continue;
		}
		if (STORE_OPS.has(op) || /^(ld(add|clr|set|eor|swp)|swp|cas|st)/.test(op)) reset();
		const mv = /^mov x(\d+), x(\d+)$/.exec(t);
		const ad = /^add x(\d+), x(\d+), #(\d+)$/.exec(t);
		const defs = x_defs(t);
		for (const d of defs) bump(d);
		if (mv && mv[1] !== mv[2]) roots.set(Number(mv[1]), root_of(Number(mv[2])));
		if (ad && ad[1] !== ad[2]) {
			const [r, o] = root_of(Number(ad[2]));
			roots.set(Number(ad[1]), [r, o + Number(ad[3])]);
		}
	}
	return changed;

	function bump(d: number): void {
		version.set(d, ver(d) + 1);
		roots.delete(d);
		// Roots derived from d are stale.
		for (const [k, [r]] of roots) if (r === `x${d}@${ver(d) - 1}`) roots.delete(k);
	}
}

/** Every FP register a line writes, fully or partly: the first operand of
 *  any op that defines one (lane inserts included), both of an `ldp`, all
 *  of an `ld1`-style list; unparsed shapes count every FP operand. */
export function fp_written(t: string): number[] {
	const sp = t.indexOf(" ");
	if (sp < 0) return [];
	const op = t.slice(0, sp);
	if (NO_DEF_OPS.has(op)) return [];
	const ops = t.slice(sp + 1).split(",");
	if (op === "ldp") return fp_nums(ops.slice(0, 2).join(","));
	if (op.startsWith("ld")) {
		const list = /^\{([^}]*)\}/.exec(t.slice(sp + 1).trim());
		if (list) return fp_nums(list[1]);
	}
	return fp_nums(ops[0]);
}

export function forward_fp_reloads_lines(input: string[]): string[] {
	if (!input.some((l) => /^\s*(str|stur) [dq]\d+, /.test(l))) return input;
	const lines = input.slice();
	let changed = false;
	let s = 0;
	for (let i = 0; i <= lines.length; i++) {
		if (i === lines.length || strip(lines[i]) === "ret") {
			const end = Math.min(i + 1, lines.length);
			const chunk = lines.slice(s, end);
			if (forward_chunk(chunk)) {
				for (let k = 0; k < chunk.length; k++) lines[s + k] = chunk[k];
				changed = true;
			}
			s = end;
		}
	}
	return changed ? lines : input;
}
