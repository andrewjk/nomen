import { function_end, function_names } from "./asm_function_extent.ts";

/**
 * Shrink-wrapping: frameless early returns run before the prologue.
 *
 * A recursive function's base cases test a parameter and return a constant,
 * but they run after the full prologue and leave through the shared
 * epilogue — fibonacci paid a frame-record push, a frame reservation and
 * their undo on every leaf call, half of all calls:
 *
 *     fibonacci:                          fibonacci:
 *     stp x29, x30, [sp, #-16]!           mov x9, x0
 *     sub sp, sp, #64                     cbnz x0, end_144
 *     mov x29, sp                         mov x0, #0
 *     mov x9, x0                          ret
 *     cbnz x0, end_144             →      end_144:
 *     mov x0, #0                          cmp x9, #1
 *     b L.return_0                        b.ne end_145
 *     end_144:                            mov x0, #1
 *     cmp x9, #1                          ret
 *     b.ne end_145                        end_145:
 *     mov x0, #1                          stp x29, x30, [sp, #-16]!
 *     b L.return_0                        sub sp, sp, #64
 *     end_145:                            mov x29, sp
 *     …                                   …
 *
 * The prefix — the code between `mov x29, sp` and a cut label C — moves
 * above the prologue, each `b R` in it to a return label whose path is
 * only the epilogue becomes `ret`, and the prologue goes right below C.
 *
 * Soundness:
 * - The prologue is exactly the frame-record push, callee-saved pushes,
 *   parks of argument registers in saved callee-saved registers
 *   (`mov x19, x0`), a `sub sp, sp, #imm` and `mov x29, sp`: it writes sp,
 *   x29, the parked registers and stack memory below the caller's sp, and
 *   leaves the flags alone.
 * - Every prefix instruction is an integer operation on x0–x17 and parked
 *   registers: register-only, or one load or store through a register base
 *   (no sp, no x29, no write-back); a forward branch to a label inside the
 *   prefix or to C; or a `b R`. No call, no x18, x29, x30 or unparked
 *   callee-saved register. A load or store through an argument pointer
 *   cannot reach the stack below the caller's sp — nothing valid lives
 *   there — so it commutes with the prologue's pushes.
 * - A park the prefix names (or whose argument register it names) is
 *   renamed in the prefix to a scratch register x9–x15 the function names
 *   nowhere: `mov xT, xA` at entry stands for the park, and `mov xC, xT`
 *   after the prologue at C gives xC the value the original held there.
 *   Other parks stay in the prologue (the prefix leaves their arguments
 *   alone). So running the prefix first and the prologue at C leaves every
 *   register, flag and memory word the original order did when control
 *   reaches C.
 * - A `b R` path holds only epilogue lines (the frame release, callee-saved
 *   and frame-record pops, jumps to labels) up to `ret`. On a prefix path
 *   the prologue has not run and no callee-saved register was written, so
 *   the pops would only restore the values the registers still hold: `ret`
 *   returns the same x0–x7/d0–d7 to the same x30 with the same sp.
 * - Arguments spilled to the frame right below `mov x29, sp`
 *   (`str x1, [x29, #0]`, or a pair) are parked the same way: a scratch
 *   register copied at entry stands for the slot in the prefix, where only
 *   loads of exactly that slot may name x29, and the spill itself moves
 *   below the prologue at C, storing the scratch register.
 * - Nothing enters the prefix or C except from the prefix: every label in
 *   it, C included, is defined once and referenced nowhere else in the
 *   program (no branch, no address, no data word), and the prefix holds no
 *   backward branch. So the prologue still runs exactly once on every path
 *   that reaches the body.
 * - The function's entry is an ordinary header (`.p2align`, `.globl`
 *   lines, aliases, labels) and is not `main`, whose prologue and epilogue
 *   carry the runtime's setup and shutdown. A return path that does more
 *   than restore (defer, cleanup, audit hooks) is not an exit, so the cut
 *   stays above any branch to it.
 *
 * Runs last in the pipeline, once the prologue's save set is final.
 * Kill-switch: `set_shrink_wrap_enabled(false)`.
 */

let shrink_wrap_on = true;

export function shrink_wrap_enabled(): boolean {
	return shrink_wrap_on;
}

export function set_shrink_wrap_enabled(enabled: boolean): void {
	shrink_wrap_on = enabled;
}

const STP_FRAME = "stp x29, x30, [sp, #-16]!";
const LDP_FRAME = "ldp x29, x30, [sp], #16";
const CS_X = "(?:x19|x2[0-8])";
const CS_D = "(?:d(?:[89]|1[0-5]))";
const CS = `(?:${CS_X}|${CS_D})`;
// Prologue lines between the frame-record push and `mov x29, sp`.
const PROLOGUE_RE = new RegExp(
	`^(?:str ${CS}, \\[sp, #-16\\]!|stp ${CS}, ${CS}, \\[sp, #-(?:16|32)\\]!|sub sp, sp, #\\d+|mov ${CS_X}, x[0-7])$`,
);
// Epilogue lines on a return label's path to `ret`.
const EPILOGUE_RE = new RegExp(
	`^(?:add sp, sp, #\\d+|ldr ${CS}, \\[sp\\], #16|ldp ${CS}, ${CS}, \\[sp\\], #(?:16|32)|ldp x29, x30, \\[sp\\], #16)$`,
);
const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
const NAME_RE = /[A-Za-z_.$][\w.$]*/g;

// Register-only integer operations a prefix may hold.
const PURE_OPS = new Set([
	"mov",
	"movz",
	"movn",
	"movk",
	"add",
	"adds",
	"sub",
	"subs",
	"cmp",
	"cmn",
	"tst",
	"and",
	"ands",
	"orr",
	"orn",
	"eor",
	"eon",
	"bic",
	"mvn",
	"neg",
	"negs",
	"lsl",
	"lsr",
	"asr",
	"ror",
	"mul",
	"madd",
	"msub",
	"smulh",
	"umulh",
	"sdiv",
	"udiv",
	"csel",
	"csinc",
	"csinv",
	"csneg",
	"cset",
	"csetm",
	"cinc",
	"cinv",
	"cneg",
	"ccmp",
	"ccmn",
	"sxtw",
	"sxth",
	"sxtb",
	"uxth",
	"uxtb",
	"ubfx",
	"sbfx",
	"ubfiz",
	"sbfiz",
	"clz",
	"rbit",
	"rev",
]);
const CONDS = new Set([
	"eq",
	"ne",
	"cs",
	"hs",
	"cc",
	"lo",
	"mi",
	"pl",
	"vs",
	"vc",
	"hi",
	"ls",
	"ge",
	"lt",
	"gt",
	"le",
	"al",
]);

function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

/** A register operand a prefix may name: x0–x17 (either view) or zero. */
function scratch_reg(tok: string): boolean {
	if (tok === "xzr" || tok === "wzr") return true;
	const m = /^[xw](\d+)$/.exec(tok);
	return m !== null && Number(m[1]) <= 17;
}

type RegOk = (tok: string) => boolean;

const MEM_OP_RE =
	/^(?:ldr|ldrb|ldrh|ldrsb|ldrsh|ldrsw|str|strb|strh) ([xw]\d+|xzr|wzr), \[([^\]]+)\]$/;

/** Whether `t` is an integer operation over registers `ok` admits: a
 *  register-only operation, or a single load or store whose address is a
 *  register base (no sp, no x29, no write-back) plus an immediate or an
 *  index register. */
function pure_instruction(t: string, ok: RegOk): boolean {
	const sp = t.indexOf(" ");
	if (sp < 0) return false;
	const op = t.slice(0, sp);
	const mem = MEM_OP_RE.exec(t);
	if (mem) {
		if (!ok(mem[1])) return false;
		const parts = mem[2].split(",").map((x) => x.trim());
		if (!/^x\d+$/.test(parts[0]) || !ok(parts[0])) return false;
		if (parts.length === 1) return true;
		if (parts.length === 2 && /^#-?\d+$/.test(parts[1])) return true;
		if (!ok(parts[1])) return false;
		if (parts.length === 2) return true;
		return parts.length === 3 && /^(?:lsl|[su]xt[wx])(?: #\d+)?$/.test(parts[2]);
	}
	if (!PURE_OPS.has(op)) return false;
	for (const raw of t.slice(sp + 1).split(",")) {
		const tok = raw.trim();
		if (ok(tok) || CONDS.has(tok)) continue;
		if (/^#-?(?:0x[0-9a-f]+|\d+)$/i.test(tok)) continue;
		if (/^(?:lsl|lsr|asr|ror) #\d+$/.test(tok)) continue;
		if (/^[su]xt[bhwx](?: #\d+)?$/.test(tok)) continue;
		return false;
	}
	return true;
}

/** The label a prefix branch targets, or null when `t` is no such branch.
 *  `cond` is false only for the unconditional `b`. */
function branch_of(t: string, ok: RegOk): { label: string; cond: boolean } | null {
	let m = /^b ([A-Za-z_.$][\w.$]*)$/.exec(t);
	if (m) return { label: m[1], cond: false };
	m = /^b\.(\w+) ([A-Za-z_.$][\w.$]*)$/.exec(t);
	if (m && CONDS.has(m[1])) return { label: m[2], cond: true };
	m = /^cbn?z ([xw]\d+), ([A-Za-z_.$][\w.$]*)$/.exec(t);
	if (m && ok(m[1])) return { label: m[2], cond: true };
	m = /^tbn?z ([xw]\d+), #\d+, ([A-Za-z_.$][\w.$]*)$/.exec(t);
	if (m && ok(m[1])) return { label: m[2], cond: true };
	return null;
}

/** Index of the line program-wide that defines each label (-1 when it is
 *  defined more than once), and how many lines name each identifier. */
export interface ProgramIndex {
	label_at: Map<string, number>;
	refs: Map<string, number>;
	/** function_names (asm_function_extent.ts), for function extents. */
	names: Set<string>;
}

function index_program(lines: string[]): ProgramIndex {
	const label_at = new Map<string, number>();
	const refs = new Map<string, number>();
	for (let i = 0; i < lines.length; i++) {
		const t = code(lines[i]);
		if (t === "") continue;
		const lm = LABEL_RE.exec(t);
		if (lm) {
			label_at.set(lm[1], label_at.has(lm[1]) ? -1 : i);
			continue;
		}
		const seen = new Set<string>();
		for (const m of t.matchAll(NAME_RE)) {
			if (seen.has(m[0])) continue;
			seen.add(m[0]);
			refs.set(m[0], (refs.get(m[0]) ?? 0) + 1);
		}
	}
	return { label_at, refs, names: function_names(lines) };
}

/** The header labels above the frame-record push at `p` (null when the push
 *  is not an ordinary function entry). */
function header_labels(lines: string[], p: number): string[] | null {
	const labels: string[] = [];
	for (let q = p - 1; q >= 0; q--) {
		const t = code(lines[q]);
		if (t === "") continue;
		if (t.startsWith(".p2align")) return labels.length > 0 ? labels : null;
		if (t.startsWith(".globl")) continue;
		if (/^[\w.$]+ = [\w.$]+$/.test(t)) {
			labels.push(t.split(" ")[0]);
			continue;
		}
		const lm = LABEL_RE.exec(t);
		if (lm) {
			labels.push(lm[1]);
			continue;
		}
		return null;
	}
	return null;
}

/** Whether the path from return label line `at` is only epilogue lines up
 *  to `ret` (through jumps to labels), with the frame record popped. */
function pure_return_path(
	lines: string[],
	at: number,
	index: ProgramIndex,
	memo: Map<number, boolean>,
): boolean {
	const known = memo.get(at);
	if (known !== undefined) return known;
	let ok = false;
	let framed = false;
	let i = at + 1;
	for (let steps = 0; steps < 32 && i < lines.length; steps++, i++) {
		const t = code(lines[i]);
		if (t === "" || LABEL_RE.test(t)) continue;
		if (t === "ret") {
			ok = framed;
			break;
		}
		if (EPILOGUE_RE.test(t)) {
			if (t === LDP_FRAME) framed = true;
			continue;
		}
		const b = /^b ([A-Za-z_.$][\w.$]*)$/.exec(t);
		const to = b ? index.label_at.get(b[1]) : undefined;
		if (to !== undefined && to >= 0) {
			i = to;
			continue;
		}
		break;
	}
	memo.set(at, ok);
	return ok;
}

export interface ShrinkWrapPlan {
	/** The frame-record push line. */
	push: number;
	/** The `mov x29, sp` line. */
	fp: number;
	/** The cut label's line: the prefix is (fp, cut). */
	cut: number;
	/** Prefix lines `b R` that become `ret`. */
	exits: number[];
	/** Prologue parks the prefix touches (`mov xC, xA`, by line), with the
	 *  scratch register that stands in for xC above the prologue. */
	renames: { line: number; reg: string; src: string; temp: string }[];
	/** Arguments spilled to frame slots at the top of the prefix, with the
	 *  scratch registers that stand in for the slots above the prologue. */
	spills: Spill[];
}

interface Spill {
	line: number;
	srcs: string[];
	slot: string;
	temps: string[];
}

const SPILL_RE = /^(?:str (x[0-8])|stp (x[0-8]), (x[0-8])), (\[x29(?:, #\d+)?\])$/;
const RELOAD_RE = /^(?:ldr (x\d+)|ldp (x\d+), (x\d+)), (\[x29(?:, #\d+)?\])$/;

/** `[x29]` and `[x29, #0]` are one slot. */
const slot_name = (address: string): string => (address === "[x29]" ? "[x29, #0]" : address);

/** A prefix load of a spilled argument: the spill it reads and the
 *  registers it sets. */
function reload_of(t: string, spills: Spill[]): { spill: Spill; into: string[] } | null {
	const m = RELOAD_RE.exec(t);
	if (!m) return null;
	const into = m[1] ? [m[1]] : [m[2], m[3]];
	const spill = spills.find((s) => s.slot === slot_name(m[4]) && s.srcs.length === into.length);
	return spill && into.every(scratch_reg) ? { spill, into } : null;
}

const mentions = (t: string, n: string): boolean => new RegExp(`\\b[xw]${n}\\b`).test(t);

/**
 * The shrink-wrap plan for the function whose frame-record push is line
 * `p`, or null when it has no frameless early return to hoist.
 */
export function shrink_wrap_plan(
	lines: string[],
	p: number,
	index: ProgramIndex,
	memo: Map<number, boolean> = new Map(),
): ShrinkWrapPlan | null {
	if (code(lines[p]) !== STP_FRAME) return null;
	const heads = header_labels(lines, p);
	if (!heads || heads.some((h) => h === "main" || h === "_main")) return null;
	let fp = -1;
	const saved = new Set<string>();
	const parks: { line: number; reg: string; src: string }[] = [];
	for (let i = p + 1; i < lines.length && i < p + 24; i++) {
		const t = code(lines[i]);
		if (t === "") continue;
		if (t === "mov x29, sp") {
			fp = i;
			break;
		}
		if (!PROLOGUE_RE.test(t)) return null;
		const sub = /^sub sp, sp, #(\d+)$/.exec(t);
		if (sub && Number(sub[1]) >= 4096) return null;
		const park = /^mov (x\d+), (x\d+)$/.exec(t);
		if (park) {
			// Parked after its save, once.
			if (!saved.has(park[1]) || parks.some((k) => k.reg === park[1])) return null;
			parks.push({ line: i, reg: park[1], src: park[2] });
			continue;
		}
		for (const m of t.matchAll(/\b(x\d+|d\d+)\b/g)) saved.add(m[1]);
	}
	if (fp < 0) return null;
	const parked = new Set(parks.map((k) => k.reg));
	// A parked register stands for its argument above the prologue.
	const ok: RegOk = (tok) =>
		scratch_reg(tok) || (/^[xw]\d+$/.test(tok) && parked.has(`x${tok.slice(1)}`));

	// Argument spills that open the prefix.
	const spills: Spill[] = [];
	let top = fp + 1;
	for (; top < lines.length; top++) {
		const t = code(lines[top]);
		if (t === "") continue;
		const m = SPILL_RE.exec(t);
		if (!m) break;
		const slot = slot_name(m[4]);
		if (spills.some((s) => s.slot === slot)) return null;
		spills.push({ line: top, srcs: m[1] ? [m[1]] : [m[2], m[3]], slot, temps: [] });
	}

	// Scan the prefix: forward branches only, every target resolved by the
	// cut, at least one exit.
	const unresolved = new Set<string>();
	const prefix_labels = new Set<string>();
	const exits: number[] = [];
	let best: { cut: number; exits: number[] } | null = null;
	for (let i = top; i < lines.length; i++) {
		const t = code(lines[i]);
		if (t === "") continue;
		const lm = LABEL_RE.exec(t);
		if (lm) {
			if (index.label_at.get(lm[1]) !== i) break;
			unresolved.delete(lm[1]);
			if (unresolved.size === 0 && exits.length > 0) {
				// Nothing outside the prefix may name a prefix label or C.
				const all = [...prefix_labels, lm[1]];
				if (all.every((l) => (index.refs.get(l) ?? 0) === local_refs(lines, fp, i, l))) {
					best = { cut: i, exits: exits.slice() };
				}
			}
			prefix_labels.add(lm[1]);
			continue;
		}
		if (pure_instruction(t, ok) || reload_of(t, spills)) continue;
		const br = branch_of(t, ok);
		if (!br) break;
		const at = index.label_at.get(br.label);
		if (at === undefined || at < 0) break;
		if (at > i) {
			if (!br.cond && pure_return_path(lines, at, index, memo)) {
				// `b R` into the epilogue: an exit.
				exits.push(i);
				continue;
			}
			unresolved.add(br.label);
			continue;
		}
		// A backward branch: a loop the prologue would have to stay out of.
		break;
	}
	if (!best) return null;

	// Parks the prefix touches (it names the park or its argument) are
	// renamed to a scratch register the function never names: copied from
	// the argument at entry, copied into the park below the prologue.
	const renames: ShrinkWrapPlan["renames"] = [];
	const touched = parks.filter((k) => {
		for (let i = fp + 1; i < best!.cut; i++) {
			const t = code(lines[i]);
			if (mentions(t, k.reg.slice(1)) || mentions(t, k.src.slice(1))) return true;
		}
		return false;
	});
	if (touched.length > 0 || spills.length > 0) {
		// The whole function, past any mid-body `.p2align` too
		// (asm_function_extent.ts), names none of the scratch registers.
		const end = function_end(lines, p, index.names);
		const named = new Set<string>();
		for (let i = p; i < end; i++) {
			for (const m of code(lines[i]).matchAll(/\b[xw](\d+)\b/g)) named.add(m[1]);
		}
		const spare = ["9", "10", "11", "12", "13", "14", "15"].filter((n) => !named.has(n));
		const wanted = touched.length + spills.reduce((n, s) => n + s.srcs.length, 0);
		if (spare.length < wanted) return null;
		for (const k of touched) renames.push({ ...k, temp: `x${spare.shift()}` });
		for (const s of spills) s.temps = s.srcs.map(() => `x${spare.shift()}`);
	}
	return { push: p, fp, cut: best.cut, exits: best.exits, renames, spills };
}

/** Lines in (fp, cut) naming `label`. */
function local_refs(lines: string[], fp: number, cut: number, label: string): number {
	let n = 0;
	for (let i = fp + 1; i < cut; i++) {
		const t = code(lines[i]);
		if (t === "" || LABEL_RE.test(t)) continue;
		for (const m of t.matchAll(NAME_RE)) {
			if (m[0] === label) {
				n++;
				break;
			}
		}
	}
	return n;
}

/** Index of the whole program, for shrink_wrap_plan callers. */
export function shrink_wrap_index(lines: string[]): ProgramIndex {
	return index_program(lines);
}

/** shrink_wrap over lines: returns `input` itself when nothing changed. */
export function shrink_wrap_lines(input: string[]): string[] {
	if (!shrink_wrap_on) return input;
	let index: ProgramIndex | null = null;
	const memo = new Map<number, boolean>();
	let out: string[] | null = null;
	for (let p = 0; p < input.length; p++) {
		if (code(input[p]) !== STP_FRAME) continue;
		index ??= index_program(input);
		const plan = shrink_wrap_plan(input, p, index, memo);
		if (!plan) continue;
		out ??= input.slice();
		const renamed = new Set(plan.renames.map((r) => r.line));
		const prologue = input
			.slice(plan.push, plan.fp + 1)
			.filter((l, k) => code(l) !== "" && !renamed.has(plan.push + k));
		for (let i = plan.push; i <= plan.fp; i++) out[i] = "";
		out[plan.push] = [
			...plan.renames.map((r) => `mov ${r.temp}, ${r.src}`),
			...plan.spills.flatMap((s) => s.srcs.map((src, k) => `mov ${s.temps[k]}, ${src}`)),
		].join("\n");
		for (const s of plan.spills) out[s.line] = "";
		for (let i = plan.fp + 1; i < plan.cut; i++) {
			const reload = reload_of(code(input[i]), plan.spills);
			if (reload) {
				out[i] = reload.into.map((r, k) => `mov ${r}, ${reload.spill.temps[k]}`).join("\n");
				continue;
			}
			for (const r of plan.renames) {
				const n = r.reg.slice(1);
				out[i] = out[i]
					.replace(new RegExp(`\\bx${n}\\b`, "g"), r.temp)
					.replace(new RegExp(`\\bw${n}\\b`, "g"), `w${r.temp.slice(1)}`);
			}
		}
		for (const e of plan.exits) {
			const indent = input[e].match(/^\s*/)?.[0] ?? "";
			out[e] = `${indent}ret`;
		}
		out[plan.cut] = [
			input[plan.cut],
			...prologue,
			...plan.renames.map((r) => `mov ${r.reg}, ${r.temp}`),
			...plan.spills.map(
				(s) => `${s.temps.length === 1 ? "str" : "stp"} ${s.temps.join(", ")}, ${s.slot}`,
			),
		].join("\n");
		p = plan.cut;
	}
	if (!out) return input;
	return out.filter((l, k) => l !== "" || input[k] === "").flatMap((l) => l.split("\n"));
}
