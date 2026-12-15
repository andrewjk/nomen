import { exact_defs } from "./asm_liveness.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Zero-store forwarding into vector reloads.
 *
 * A resident NEON kernel loads its lane state from the buffers the code
 * just above it zeroed (mandelbrot's `zr/zi/d` resets):
 *
 *     fmov d9, #0.0                    fmov d9, #0.0
 *     dup v9.2d, v9.d[0]               dup v9.2d, v9.d[0]
 *     str q9, [x11, #0]                str q9, [x11, #0]
 *     …                          →     …
 *     ldr x12, [x19, #8]               ldr x12, [x19, #8]
 *     ldr q20, [x12, #0]               dup v20.2d, xzr
 *
 * The reload waits on store-to-load forwarding at the head of the kernel;
 * the `dup` does not touch memory.
 *
 * Straight-line only: labels, unconditional branches, calls and returns
 * (and unparsed lines) forget everything; a conditional branch's
 * fall-through continues the scan. Tracked facts:
 * - registers holding all-zero 128 bits (`movi #0`, `fmov dN, #0.0` /
 *   `fmov dN, xzr`, which clear the upper half, and a `dup` of a zero lane);
 * - where a base register came from: `ldr xB, [xS, #k]` names it by
 *   (xS, k), so two loads of the same buffer pointer give the same key
 *   while xS is unchanged (each def of a register starts a new version);
 * - 16-byte cells known to hold zero, set by a q store of a zero register.
 * Any other store, pair store, atomic or call forgets every cell, so no
 * aliasing reasoning is needed: between a zero store and the reload, only
 * zero stores happened. (A zero store cannot change the reloaded base
 * pointer: buffer data and the struct holding its pointer are separate
 * allocations.)
 */

const MEM_WRITE_RE = /^(st|stp|stl|swp|ld(add|clr|set|eor)|cas)/;
const FLOW_RE = /^(b|bl|blr|br|ret|svc)$/;

export function forward_zero_stores_lines(input: string[]): string[] {
	if (!input.some((l) => /^\s*str q\d+, /.test(l))) return input;
	let out: string[] | null = null;
	const zero = new Set<number>();
	const version = new Map<string, number>();
	const base_key = new Map<string, string>();
	const cells = new Set<string>();
	const reset = (): void => {
		zero.clear();
		base_key.clear();
		cells.clear();
	};
	const ver = (r: string): number => version.get(r) ?? 0;
	const key_of = (b: string): string => base_key.get(b) ?? `=${b}@${ver(b)}`;

	for (let i = 0; i < input.length; i++) {
		const raw = input[i];
		const c = raw.indexOf("//");
		const t = (c < 0 ? raw : raw.slice(0, c)).trim();
		if (!t || t.startsWith(".")) continue;
		if (/^[\w.$]+:$/.test(t)) {
			reset();
			continue;
		}
		const ins = parse_asm_instruction_shared(t, i + 1);
		if (!ins) {
			reset();
			continue;
		}
		if (FLOW_RE.test(ins.op)) {
			reset();
			continue;
		}

		// Reload of a zero cell.
		let m = /^ldr q(\d+), \[(x\d+)(?:, #(\d+))?\]$/.exec(t);
		if (m && cells.has(`${key_of(m[2])}+${m[3] ?? "0"}`)) {
			const n = Number(m[1]);
			out ??= input.slice();
			// `dup` from xzr, not `movi`: the asm passes parse this form.
			out[i] = `dup v${n}.2d, xzr`;
			zero.add(n);
			continue;
		}

		// Zero store into a cell.
		m = /^str q(\d+), \[(x\d+)(?:, #(\d+))?\]$/.exec(t);
		if (m) {
			if (zero.has(Number(m[1]))) cells.add(`${key_of(m[2])}+${m[3] ?? "0"}`);
			else cells.clear();
			continue;
		}
		if (MEM_WRITE_RE.test(ins.op)) cells.clear();

		// Register facts.
		const defs = exact_defs(ins);
		// Vector defs carry their arrangement (`v9.2d`).
		const fp_def = defs.map((d) => d.replace(/\..*$/, "")).find((d) => /^[bhsdqv]\d+$/.test(d));
		if (fp_def) {
			const n = Number(fp_def.slice(1));
			const is_zero =
				/^movi v\d+\.(2d|16b|4s), #0$/.test(t) ||
				/^fmov d\d+, (#0\.0|xzr)$/.test(t) ||
				/^dup v\d+\.2d, xzr$/.test(t) ||
				(() => {
					const dm = /^dup v\d+\.2d, v(\d+)\.d\[[01]\]$/.exec(t);
					return !!dm && zero.has(Number(dm[1]));
				})();
			if (is_zero) zero.add(n);
			else zero.delete(n);
		}
		for (const d of defs) {
			const x = d.replace(/^w/, "x");
			if (!/^x\d+$/.test(x)) continue;
			version.set(x, ver(x) + 1);
			base_key.delete(x);
		}
		for (const o of ins.operands) {
			if (o.kind === "mem" && o.writeback !== undefined) {
				version.set(o.base, ver(o.base) + 1);
				base_key.delete(o.base);
			}
		}
		const lm = /^ldr (x\d+), \[(x\d+)(?:, #(\d+))?\]$/.exec(t);
		if (lm && lm[1] !== lm[2]) {
			base_key.set(lm[1], `${lm[2]}@${ver(lm[2])}#${lm[3] ?? "0"}`);
		}
	}
	return out ?? input;
}
