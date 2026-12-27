import { flat_lines } from "../build_common/asm_lines.ts";
import { exact_defs } from "./asm_liveness.ts";
import { code } from "./asm_loop_carry.ts";
import { dead_from, LABEL_RE, reg_probe } from "./asm_zero_branch.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * A value read back soon after it was stored stays in a register.
 *
 * A `ref int` a function steps twice (a random number's seed, a parser's
 * position) is stored and then loaded again, and the load waits for the store:
 *
 *     str x0, [x22]                 str x0, [x22]
 *     asr x0, x0, #16               mov x9, x0
 *     …                      →      asr x0, x0, #16
 *     ldr x0, [x22]                 …
 *                                   mov x0, x9
 *
 * The store stays. Between the two, on the straight line from one to the other
 * (branches may leave it, nothing may join it):
 *
 * - nothing writes the base register, and the only other stores are through the
 *   same base to other words;
 * - nothing calls;
 * - the copy's register isn't named, and it is dead at the store on every path.
 *
 * With the stored register itself unchanged at the load, no copy is needed.
 *
 * Kill-switch: `set_store_carry_enabled(false)`.
 */

let store_carry_on = true;

export function set_store_carry_enabled(enabled: boolean): void {
	store_carry_on = enabled;
}

const STORE_RE = /^str (x\d+), \[(x\d+)(?:, #(\d+))?\]$/;
const LOAD_RE = /^ldr (x\d+), \[(x\d+)(?:, #(\d+))?\]$/;
const FREE_REGS = ["x9", "x10", "x11", "x12", "x13", "x14", "x15", "x7", "x6", "x5", "x4", "x3"];
/** Instructions that neither store, call nor leave for good. */
const PLAIN_RE =
	/^(?:add|sub|and|orr|eor|bic|lsl|lsr|asr|mul|madd|msub|neg|negs|mvn|smulh|umulh|sdiv|udiv|ubfx|sbfx|sxt[bhw]|uxt[bh]|cmp|cmn|tst|csel|cset|cinc|cneg|csinc|csneg|clz|rbit|mov|movz|movn|movk|adr|adrp|ldr|ldrb|ldrh|ldrsw|ldrsb|ldrsh|ldur|b\.\w+|cbn?z|tbn?z) /;
const MAX_LINES = 40;

/** store_carry over lines: returns `input` itself when nothing changed. */
export function store_carry_lines(input: string[]): string[] {
	if (!store_carry_on) return input;
	const t = input.map(code);
	const out = input.slice();
	const labels = new Map<string, number>();
	const twice = new Set<string>();
	t.forEach((l, i) => {
		const m = LABEL_RE.exec(l);
		if (!m) return;
		if (labels.has(m[1])) twice.add(m[1]);
		labels.set(m[1], i);
	});
	for (const name of twice) labels.delete(name);
	let changed = false;
	for (let i = 0; i < t.length; i++) {
		const store = STORE_RE.exec(t[i]);
		if (!store) continue;
		const [, value, base] = store;
		const at = Number(store[3] ?? 0);
		const load = find_load(t, i, base, at, value);
		if (!load) continue;
		const dest = LOAD_RE.exec(t[load.line])![1];
		if (load.kept) {
			t[load.line] = dest === value ? "" : `mov ${dest}, ${value}`;
			out[load.line] = t[load.line];
			changed = true;
			continue;
		}
		const between = t.slice(i, load.line + 1).join("\n");
		const free = FREE_REGS.find(
			(r) =>
				!new RegExp(`\\b[xw]${r.slice(1)}\\b`).test(between) &&
				dead_from(t, labels, i + 1, reg_probe(r)),
		);
		if (!free) continue;
		// Both views gain the copy without shifting the lines: the walk above
		// reads a line at a time, so it goes on the store's own line in `out`
		// and its register is taken for the lines between in `t`.
		out[i] = `${out[i]}\nmov ${free}, ${value}`;
		out[load.line] = `mov ${dest}, ${free}`;
		t[load.line] = out[load.line];
		changed = true;
	}
	return changed ? flat_lines(out.filter((l, i) => l !== "" || input[i] === "")) : input;
}

/** The load that reads back the store at line `i`, and whether the stored
 *  register still holds the value there. */
function find_load(
	t: string[],
	i: number,
	base: string,
	at: number,
	value: string,
): { line: number; kept: boolean } | undefined {
	if (value === base) return undefined;
	let kept = true;
	for (let k = i + 1, n = 0; k < t.length && n < MAX_LINES; k++) {
		const text = t[k];
		if (text === "") continue;
		n++;
		const load = LOAD_RE.exec(text);
		if (load && load[2] === base && Number(load[3] ?? 0) === at) return { line: k, kept };
		const other = STORE_RE.exec(text);
		if (other) {
			if (other[2] !== base || Math.abs(Number(other[3] ?? 0) - at) < 8) return undefined;
			continue;
		}
		if (!PLAIN_RE.test(text) || /\]!|\], #/.test(text)) return undefined;
		if (/^(?:b\.|cbn?z|tbn?z)/.test(text)) continue;
		const instr = parse_asm_instruction_shared(text, k + 1);
		if (!instr) return undefined;
		for (const d of exact_defs(instr)) {
			const reg = d.replace(/^w/, "x");
			if (reg === base) return undefined;
			if (reg === value) kept = false;
		}
	}
	return undefined;
}
