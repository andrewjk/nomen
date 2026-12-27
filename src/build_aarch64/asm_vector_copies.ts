import { ends_straight_line } from "./asm_classify.ts";
import { parse_asm_instruction_shared } from "./lift_asm.ts";

/**
 * Vector copy propagation on straight-line code.
 *
 * Store-to-load forwarding (`asm_vector_forward.ts`) turns each reload of
 * a cell into a copy from the register that holds it, and that copy is
 * usually read once and then overwritten:
 *
 *     mov v13.16b, v4.16b               (gone)
 *     fadd v14.2d, v13.2d, v13.2d  →    fadd v14.2d, v4.2d, v4.2d
 *     mov v13.16b, v0.16b               (gone)
 *     fmul v15.2d, v14.2d, v13.2d       fmul v15.2d, v14.2d, v0.2d
 *
 * For each `mov vD.16b, vS.16b`, reads of vD (any spelling) on the lines
 * after it become reads of vS, while neither register is redefined. When
 * vD is then wholly redefined, nothing can read the copy, and it goes.
 *
 * Soundness:
 * - The scan stops at a label something jumps to, at any branch, call or
 *   return, and at a line it can't parse: the copy stays (the renamed
 *   reads before that point still read the same value).
 * - It stops, keeping the copy, at any write to vS, and at a write to vD
 *   that also reads it: a lane-indexed destination (`mov v13.d[0], x0`)
 *   or an accumulating op (`fmla`, `bsl`, `ins`, …).
 * - Only operands after the destination(s) are renamed.
 *
 * Kill-switch: `set_vector_copy_prop_enabled(false)`.
 */

let copy_prop_on = true;

export function set_vector_copy_prop_enabled(enabled: boolean): void {
	copy_prop_on = enabled;
}

const COPY_RE = /^mov v(\d+)\.16b, v(\d+)\.16b$/;
// Ops whose destination is also an input.
const ACCUM_RE =
	/^(fmla|fmls|mla|mls|bsl|bit|bif|ins|tbx|sdot|udot|fcmla|fmlal|fmlal2|fmlsl|fmlsl2|sqrdmlah|sqrdmlsh|smlal|smlal2|umlal|umlal2|smlsl|smlsl2|umlsl|umlsl2|sadalp|uadalp|sri|sli|srsra|ursra|ssra|usra)$/;

/** Split an operand list at top-level commas (brackets and braces nest). */
function split_operands(s: string): string[] {
	const out: string[] = [];
	let depth = 0;
	let cur = "";
	for (const ch of s) {
		if (ch === "[" || ch === "{") depth++;
		if (ch === "]" || ch === "}") depth--;
		if (ch === "," && depth === 0) {
			out.push(cur.trim());
			cur = "";
			continue;
		}
		cur += ch;
	}
	if (cur.trim()) out.push(cur.trim());
	return out;
}

/** How many leading operands an instruction writes. */
function def_count(op: string, first: string | undefined): number {
	if (/^(st|cmp|cmn|tst|ccmp|ccmn|fcmp|fcmpe|fccmp|fccmpe)/.test(op)) return 0;
	if (op === "ldp" || op === "ldnp" || op === "ldpsw") return 2;
	return first !== undefined && /^[a-z]+\d+/.test(first) ? 1 : 0;
}

function vector_num(operand: string): number | null {
	const m = /^\{?\s*[vqdsbh](\d+)\b/.exec(operand);
	return m ? Number(m[1]) : null;
}

/** One line's role for the scan: a stop (label something jumps to,
 *  branch, call, return, unparsed or multi-register line), nothing
 *  (blank, directive, label only fallen into), or an instruction. */
type LineInfo =
	| { kind: "stop" }
	| { kind: "skip" }
	| {
			kind: "ins";
			op: string;
			def_ops: string[];
			reads: string[];
			/** Vector registers it wholly writes. */
			writes: number[];
			/** Vector registers it writes in part (or while reading them). */
			partial: number[];
	  };

function reg_re(n: number): RegExp {
	return new RegExp(`\\b([vqdsbh])${n}\\b`, "g");
}

function mentions(ops: string[], n: number): boolean {
	const re = reg_re(n);
	return ops.some((o) => {
		re.lastIndex = 0;
		return re.test(o);
	});
}

function rename(ops: string[], from: number, to: number): string[] {
	return ops.map((o) => o.replace(reg_re(from), `$1${to}`));
}

export function propagate_vector_copies_lines(input: string[]): string[] {
	if (!copy_prop_on) return input;
	if (!input.some((l) => COPY_RE.test(l.trim()))) return input;
	// Labels something names: only those can be entered other than by
	// falling into them.
	const named = new Set<string>();
	for (const l of input) {
		const t = l.trim();
		if (/^[\w.$]+:/.test(t)) continue;
		for (const m of t.matchAll(/[A-Za-z_.$][\w.$]*/g)) named.add(m[0]);
	}
	const out = input.slice();
	const dead = new Uint8Array(input.length);
	let changed = false;

	const info = (j: number): LineInfo => {
		const t = out[j].trim();
		if (!t || dead[j] || t.startsWith("//")) return { kind: "skip" };
		// Labels before directives: a loop's own label starts with a dot too.
		const label = /^([\w.$]+):/.exec(t);
		if (label) {
			return named.has(label[1]) || t !== `${label[1]}:` ? { kind: "stop" } : { kind: "skip" };
		}
		if (t.startsWith(".")) return { kind: "skip" };
		const ins = parse_asm_instruction_shared(t, j + 1);
		if (!ins || ends_straight_line(ins.op)) return { kind: "stop" };
		const sp = t.search(/\s/);
		const op = sp < 0 ? t : t.slice(0, sp);
		const ops = sp < 0 ? [] : split_operands(t.slice(sp + 1));
		// Multi-register lists (`ld1 {v0.2d, v1.2d}`) are beyond the model.
		if (ops.some((o) => o.startsWith("{"))) return { kind: "stop" };
		const ndef = def_count(op, ops[0]);
		const def_ops = ops.slice(0, ndef);
		const writes: number[] = [];
		const partial: number[] = [];
		for (const o of def_ops) {
			const n = vector_num(o);
			if (n === null) continue;
			if (ACCUM_RE.test(op) || o.includes("[")) partial.push(n);
			else writes.push(n);
		}
		return { kind: "ins", op, def_ops, reads: ops.slice(ndef), writes, partial };
	};
	const text_of = (op: string, def_ops: string[], reads: string[]): string =>
		`${op} ${[...def_ops, ...reads].join(", ")}`;

	/**
	 * From line `from`, is register `n` dead: wholly rewritten before any
	 * read, on straight-line code? (A stop first: it may be live.)
	 */
	const dead_from = (from: number, n: number): boolean => {
		for (let j = from; j < out.length; j++) {
			const l = info(j);
			if (l.kind === "skip") continue;
			if (l.kind === "stop") return false;
			if (mentions(l.reads, n) || l.partial.includes(n)) return false;
			if (l.writes.includes(n)) return true;
		}
		return false;
	};

	/** Forward: reads of the copy read its source; a copy nothing reads goes. */
	const forward = (i: number, d: number, s: number): boolean => {
		const edits = new Map<number, string>();
		let j = i + 1;
		let end: "dead" | "live" | "s" = "live";
		for (; j < out.length; j++) {
			const l = info(j);
			if (l.kind === "skip") continue;
			if (l.kind === "stop") break;
			if (l.partial.includes(d) || l.partial.includes(s)) break;
			if (mentions(l.reads, d)) edits.set(j, text_of(l.op, l.def_ops, rename(l.reads, d, s)));
			if (l.writes.includes(s)) {
				end = "s";
				break;
			}
			if (l.writes.includes(d)) {
				end = "dead";
				break;
			}
		}
		for (const [k, text] of edits) out[k] = text;
		const gone = end === "dead" || (end === "s" && !l_writes_d(j, d) && dead_from(j + 1, d));
		if (gone) dead[i] = 1;
		return edits.size > 0 || gone;
	};
	const l_writes_d = (j: number, d: number): boolean => {
		const l = info(j);
		return l.kind === "ins" && l.writes.includes(d);
	};

	/**
	 * Backward: `op vS, …` then `mov vD, vS`, with vS dead after its reads
	 * that follow: `op` writes vD instead, those reads read vD, and the copy
	 * goes. Nothing may read or write vD between `op` and the copy (it would
	 * see the new value), or write it before vS's last read.
	 */
	const retarget = (i: number, d: number, s: number): boolean => {
		let k = i - 1;
		for (; k >= 0; k--) {
			const l = info(k);
			if (l.kind === "skip") continue;
			if (l.kind === "stop") return false;
			if (mentions(l.reads, d) || l.writes.includes(d) || l.partial.includes(d)) return false;
			if (l.partial.includes(s)) return false;
			if (l.writes.includes(s)) break;
		}
		if (k < 0) return false;
		const producer = info(k);
		if (producer.kind !== "ins" || producer.writes.length !== 1) return false;
		const edits = new Map<number, string>();
		let j = k + 1;
		for (; j < out.length; j++) {
			if (j === i) continue;
			const l = info(j);
			if (l.kind === "skip") continue;
			if (l.kind === "stop") return false;
			if (l.partial.includes(s) || l.partial.includes(d)) return false;
			const reads_s = mentions(l.reads, s);
			if (j < i && mentions(l.reads, d)) return false;
			if (reads_s) edits.set(j, text_of(l.op, l.def_ops, rename(l.reads, s, d)));
			if (l.writes.includes(s)) break;
			if (l.writes.includes(d)) return false;
		}
		if (j >= out.length) return false;
		out[k] = text_of(producer.op, rename(producer.def_ops, s, d), producer.reads);
		for (const [m, text] of edits) out[m] = text;
		dead[i] = 1;
		return true;
	};

	for (let i = 0; i < out.length; i++) {
		if (dead[i]) continue;
		const copy = COPY_RE.exec(out[i].trim());
		if (!copy) continue;
		const d = Number(copy[1]);
		const s = Number(copy[2]);
		if (d === s) {
			dead[i] = 1;
			changed = true;
			continue;
		}
		if (retarget(i, d, s)) {
			changed = true;
			continue;
		}
		if (forward(i, d, s)) changed = true;
	}
	if (!changed) return input;
	return out.filter((_, i) => !dead[i]);
}
