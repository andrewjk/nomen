import { ends_straight_line } from "./asm_classify.ts";
import { fp_written, x_defs } from "./asm_spill_forward.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * A float on its way to memory skips the detour through a frame slot.
 *
 * An inlined generic call takes its argument in an integer register
 * whatever the type, so a float passed to it (`cr.set(l, xloc.load(i))`)
 * crosses over through the frame:
 *
 *     str d0, [x29, #440]             str d0, [x29, #440]
 *     ldr x0, [x29, #440]      →      ldr x0, [x29, #440]
 *     str x0, [x29, #224]             str d0, [x29, #224]
 *
 * The final store then waits on store-to-load forwarding of the slot; d0
 * has had the same 64 bits all along. The load usually reads for nothing
 * now, and late_dce drops it.
 *
 * Straight-line only: a label, branch, call, writeback of x29 or any line
 * the parser doesn't know forgets everything. A slot's register is
 * forgotten when either is written, and by any store that isn't to other
 * bytes at a constant offset from x29 (another base may alias the slot).
 *
 * Kill-switch: `set_float_slot_store_enabled(false)`.
 */

let on = true;

export function float_slot_store_enabled(): boolean {
	return on;
}

export function set_float_slot_store_enabled(enabled: boolean): void {
	on = enabled;
}

const SPILL_RE = /^str d(\d+), \[x29(?:, #(\d+))?\]$/;
const RELOAD_RE = /^ldr x(\d+), \[x29(?:, #(\d+))?\]$/;
const STORE_X_RE = /^(stu?r) x(\d+), (\[.*)$/;
const FRAME_STORE_RE = /^st(?:p|u?rb?|u?rh) .*\[x29(?:, #(-?\d+))?\]$/;
/** Ops that write memory, or registers in ways x_defs doesn't model. */
const UNMODELLED_RE = /^(?:st|swp|cas|ld(?:add|clr|set|eor|smax|smin|umax|umin|x|ax|1|2|3|4))/;

/** float_slot_store over lines: returns `input` itself when nothing changed. */
export function float_slot_store_lines(input: string[]): string[] {
	if (!on) return input;
	let out: string[] | null = null;
	/** Slot offset → the d register it was stored from. */
	const slots = new Map<number, number>();
	/** x register → the d register that holds the same bits. */
	const same = new Map<number, number>();
	const forget = (): void => {
		slots.clear();
		same.clear();
	};
	for (let i = 0; i < input.length; i++) {
		const raw = input[i];
		if (slots.size === 0 && same.size === 0 && !raw.includes("str d")) continue;
		const c = raw.indexOf("//");
		const t = (c < 0 ? raw : raw.slice(0, c)).trim();
		if (t === "") continue;
		if (
			t.includes("\n") ||
			t.startsWith(".") ||
			t.endsWith(":") ||
			ends_straight_line(t.split(/\s/)[0]) ||
			!parse_asm_instruction_shared(t, i + 1)
		) {
			forget();
			continue;
		}
		const reload = RELOAD_RE.exec(t);
		if (reload) {
			const x = Number(reload[1]);
			const d = slots.get(Number(reload[2] ?? 0));
			if (d === undefined) same.delete(x);
			else same.set(x, d);
			continue;
		}
		const st = STORE_X_RE.exec(t);
		const from = st ? same.get(Number(st[2])) : undefined;
		if (st && from !== undefined) (out ??= input.slice())[i] = `${st[1]} d${from}, ${st[3]}`;
		if (UNMODELLED_RE.test(t)) {
			const f = FRAME_STORE_RE.exec(t);
			if (!f) {
				slots.clear();
			} else {
				// Up to 32 bytes from the offset (a pair of q registers).
				const lo = Number(f[1] ?? 0);
				for (const off of slots.keys()) if (off < lo + 32 && lo < off + 8) slots.delete(off);
				const spill = SPILL_RE.exec(t);
				if (spill) slots.set(lo, Number(spill[1]));
			}
			if (!/^st(?:p|u?r[bh]?) /.test(t)) forget();
		}
		for (const d of fp_written(t)) {
			for (const [k, v] of slots) if (v === d) slots.delete(k);
			for (const [k, v] of same) if (v === d) same.delete(k);
		}
		for (const x of x_defs(t)) {
			if (x === 29) forget();
			same.delete(x);
		}
	}
	return out ?? input;
}
