/**
 * Compare-with-zero branches.
 *
 * A test against zero is emitted as a compare and a conditional branch:
 *
 *     cmp x0, #0
 *     b.eq L            →   cbz x0, L        (b.ne → cbnz)
 *
 * and a single-bit test as a mask, a compare and a branch:
 *
 *     and x0, x9, #4
 *     cbz x0, L         →   tbz x9, #2, L    (cbnz → tbnz)
 *
 * and a materialized condition as a set and a test of it:
 *
 *     cset x0, eq
 *     cbz x0, L         →   b.ne L           (cbnz → b.eq)
 *
 * and a constant that reaches a zero test takes the test's branch itself
 * (an inlined predicate's `return false` running into the caller's `if`):
 *
 *     mov x0, #0
 *     b L               →   b T
 *   L:
 *     cbz x0, T
 *
 * The move goes too when its register is dead where the branch lands; a
 * constant that fails the test branches to a new label after it.
 *
 * Soundness:
 * - `cmp` only sets the flags, so dropping it needs the flags dead after
 *   the branch, on the taken path and on the fall-through. Each path is
 *   walked forward (through labels, unconditional branches, and both sides
 *   of a `cb*`/`tb*`) until something sets the flags — a compare, a
 *   flag-setting arithmetic op, a call or a return — before anything reads
 *   them. A reader first, an indirect branch, a target outside this text
 *   or a walk that runs out of budget keeps the pair.
 * - The bit test drops the `and`, so its result register must be dead on
 *   both paths, by the same kind of walk: a full write before any read. A
 *   call reads the argument registers and kills the other caller-saved
 *   ones; a return reads x0/x1.
 * - So does the set condition, whose register must be dead the same way.
 * - `tbz`/`tbnz` reach ±32 KiB, so the target must be defined within
 *   MAX_BIT_TEST_LINES lines of the branch.
 *
 * Kill-switch: `set_zero_branch_enabled(false)`.
 */

let zero_branch_on = true;

export function zero_branch_enabled(): boolean {
	return zero_branch_on;
}

export function set_zero_branch_enabled(enabled: boolean): void {
	zero_branch_on = enabled;
}

const MAX_BIT_TEST_LINES = 1500;
const WALK_BUDGET = 160;

const CMP_ZERO_RE = /^cmp ([wx]\d+), #0(?:x0)?$/;
// The emitters spell conditional branches both `b.eq` and `beq`.
const B_EQ_NE_RE = /^b\.?(eq|ne) (\S+)$/;
const COND_B_OP_RE = /^b\.?(?:eq|ne|lt|le|gt|ge|hi|ls|hs|lo|cs|cc|mi|pl|vs|vc)$/;
const CSET_RE = /^cset ([xw])(\d+), (eq|ne|lt|le|gt|ge|hi|ls|hs|lo|mi|pl)$/;
const INVERSE: Record<string, string> = {
	eq: "ne",
	ne: "eq",
	lt: "ge",
	ge: "lt",
	le: "gt",
	gt: "le",
	hi: "ls",
	ls: "hi",
	hs: "lo",
	lo: "hs",
	mi: "pl",
	pl: "mi",
};
const AND_BIT_RE = /^and (x\d+), (x\d+), #(0x[0-9a-fA-F]+|\d+)$/;
const CB_RE = /^(cbz|cbnz) (x\d+), (\S+)$/;
export const LABEL_RE = /^([A-Za-z_.$][\w.$]*):$/;
const TEST_BRANCH_RE = /^(?:cbz|cbnz|tbz|tbnz) .*?(\S+)$/;
const B_RE = /^b (\S+)$/;
const LDP_RE = /^ldp x\d+, x\d+, (\[.*)$/;
const MOV_IMM_RE = /^mov (x\d+), #(-?\d+|0x[0-9a-fA-F]+)$/;

const FLAG_SETTERS = new Set([
	"cmp",
	"cmn",
	"tst",
	"ccmp",
	"ccmn",
	"fcmp",
	"fcmpe",
	"adds",
	"subs",
	"ands",
	"bics",
	"negs",
]);
// Everything conditional reads the flags: b.cc, csel/cset/cinc/…, ccmp/…,
// and the carry consumers.
const FLAG_READER_RE = /^(?:cs|cc|ci|cn|fcs|fcc|adc|sbc|ngc|mrs\b)/;

function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

export type Probe = (t: string, op: string) => "dead" | "live" | "on";

/** Whether the probed thing is dead on every path from line `from`. A path that
 *  comes back to a label already walked from has nothing new to say. */
export function dead_from(
	lines: string[],
	labels: Map<string, number>,
	from: number,
	probe: Probe,
): boolean {
	const seen = new Set<number>();
	const paths = [from];
	let steps = 0;
	while (paths.length) {
		let i = paths.pop()!;
		for (; ; i++) {
			if (i >= lines.length) return false;
			const t = code(lines[i]);
			if (t === "") continue;
			if (LABEL_RE.test(t)) {
				if (seen.has(i)) break;
				seen.add(i);
				continue;
			}
			if (t.startsWith(".") || ++steps > WALK_BUDGET) return false;
			const sp = t.indexOf(" ");
			const op = sp < 0 ? t : t.slice(0, sp);
			const verdict = probe(t, op);
			if (verdict === "dead") break;
			if (verdict === "live" || op === "br" || op === "ret") return false;
			const b = B_RE.exec(t);
			const tb = b ? null : TEST_BRANCH_RE.exec(t);
			if (!b && !tb && !COND_B_OP_RE.test(op)) continue;
			const at = labels.get(b ? b[1] : tb ? tb[1] : t.slice(sp + 1).trim());
			if (at === undefined) return false;
			if (b) i = at - 1;
			else paths.push(at);
		}
	}
	return true;
}

export const flags_probe: Probe = (t, op) => {
	if (COND_B_OP_RE.test(op) || FLAG_READER_RE.test(op)) return "live";
	if (FLAG_SETTERS.has(op) || op === "bl" || op === "blr" || op === "ret") return "dead";
	return "on";
};

export function reg_probe(reg: string): Probe {
	const n = Number(reg.slice(1));
	const names = new RegExp(`\\b[xw]${n}\\b`);
	const full_write = new RegExp(
		`^(?:mov|movz|movn|ldr|ldrb|ldrh|ldrsw|ldrsb|ldrsh|add|sub|mul|and|orr|eor|lsl|lsr|asr|madd|msub|udiv|sdiv|umulh|smulh|neg|mvn|adrp|adr|fmov|cset|csel|cinc|fcvtzs|scvtf|ubfx|sbfx|sxtw|uxtw|sxtb|uxtb) [xw]${n}, (.*)$`,
	);
	return (t, op) => {
		if (op === "bl" || op === "blr") {
			if (op === "blr" && names.test(t)) return "live";
			if (n <= 8) return "live";
			return n <= 17 ? "dead" : "on";
		}
		if (op === "ret") return n <= 1 ? "live" : "dead";
		if (op === "svc") return "live";
		if (!names.test(t)) return "on";
		const w = full_write.exec(t);
		if (w && !names.test(w[1])) return "dead";
		const pair = LDP_RE.exec(t);
		if (pair && !names.test(pair[1])) return "dead";
		return "live";
	};
}

const CMP_REG_RE = /^cmp (x\d+), (x\d+)$/;

/** Whether `reg` holds zero at line `at`: walking back inside the block,
 *  its last write is `mov reg, #0` (or `xzr`). Anything else that names it
 *  as a destination, a label, a branch or a call ends the walk with no. */
function zero_before(lines: string[], at: number, reg: string): boolean {
	const n = reg.slice(1);
	const named = new RegExp(`\\b[xw]${n}\\b`);
	for (let k = at - 1, steps = 0; k >= 0 && steps < 16; k--) {
		const t = code(lines[k]);
		if (t === "") continue;
		steps++;
		if (t.endsWith(":") || t.startsWith(".")) return false;
		const sp = t.indexOf(" ");
		const op = sp < 0 ? t : t.slice(0, sp);
		if (op === "bl" || op === "blr" || op === "br" || op === "ret" || op === "svc") return false;
		if (COND_B_OP_RE.test(op) || op === "b" || /^(cbn?z|tbn?z)$/.test(op)) return false;
		if (t === `mov ${reg}, #0` || t === `mov ${reg}, xzr`) return true;
		if (!named.test(t)) continue;
		// Named as a source only (str/cmp/a later operand): keep walking.
		const ops = t.slice(sp + 1);
		const first = ops.split(",")[0]?.trim() ?? "";
		const stores = /^(st|cmp|cmn|tst|ccmp|fcmp)/.test(op);
		const writes_back = /\]!|\], #/.test(ops) && new RegExp(`\\[[xw]${n}\\b`).test(ops);
		if (writes_back) return false;
		if (!stores && named.test(first)) return false;
		if (op === "ldp" && named.test(ops.split(",")[1] ?? "")) return false;
	}
	return false;
}

/** zero_branch over lines: returns `input` itself when nothing changed. */
export function zero_branch_lines(input: string[]): string[] {
	if (!zero_branch_on) return input;
	let any = false;
	for (let i = 0; i < input.length; i++) {
		const line = input[i];
		if (line.includes("cmp ") || line.includes("and ") || line.includes("cb")) {
			any = true;
			break;
		}
	}
	if (!any) return input;
	const lines = input.slice();
	// A name defined twice names no one place: it stays out of the map, and
	// a branch to it keeps its compare.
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
	// cmp xA, xB where xB was just set to zero  →  cmp xA, #0 (the null
	// and zero tests stage their constant through a register).
	for (let i = 0; i < lines.length; i++) {
		const c = CMP_REG_RE.exec(code(lines[i]));
		if (!c || c[1] === c[2]) continue;
		if (zero_before(lines, i, c[2])) {
			lines[i] = lines[i].replace(code(lines[i]), `cmp ${c[1]}, #0`);
			changed = true;
		}
	}
	// cmp xN, #0 ; b.eq/b.ne L  →  cbz/cbnz xN, L
	for (let i = 0; i < lines.length; i++) {
		const c = CMP_ZERO_RE.exec(code(lines[i]));
		if (!c) continue;
		const j = next_code(i + 1);
		if (j >= lines.length) break;
		const b = B_EQ_NE_RE.exec(code(lines[j]));
		if (!b) continue;
		const at = labels.get(b[2]);
		if (at === undefined) continue;
		if (!dead_from(lines, labels, j + 1, flags_probe)) continue;
		if (!dead_from(lines, labels, at + 1, flags_probe)) continue;
		lines[i] = "";
		lines[j] = `${b[1] === "eq" ? "cbz" : "cbnz"} ${c[1]}, ${b[2]}`;
		changed = true;
	}
	// cset xA, cc ; cbz/cbnz xA, L  →  b.<cc> L
	for (let i = 0; i < lines.length; i++) {
		const set = CSET_RE.exec(code(lines[i]));
		if (!set) continue;
		const j = next_code(i + 1);
		if (j >= lines.length) break;
		const b = CB_RE.exec(code(lines[j]));
		if (!b || b[2] !== `x${set[2]}`) continue;
		const at = labels.get(b[3]);
		if (at === undefined) continue;
		const probe = reg_probe(b[2]);
		if (!dead_from(lines, labels, j + 1, probe)) continue;
		if (!dead_from(lines, labels, at + 1, probe)) continue;
		lines[i] = "";
		lines[j] = `b.${b[1] === "cbnz" ? set[3] : INVERSE[set[3]]} ${b[3]}`;
		changed = true;
	}
	// and xA, xB, #bit ; cbz/cbnz xA, L  →  tbz/tbnz xB, #k, L
	for (let i = 0; i < lines.length; i++) {
		const a = AND_BIT_RE.exec(code(lines[i]));
		if (!a) continue;
		const value = BigInt(a[3]);
		if (value === 0n || (value & (value - 1n)) !== 0n) continue;
		const j = next_code(i + 1);
		if (j >= lines.length) break;
		const b = CB_RE.exec(code(lines[j]));
		if (!b || b[2] !== a[1]) continue;
		const at = labels.get(b[3]);
		if (at === undefined || Math.abs(at - j) > MAX_BIT_TEST_LINES) continue;
		const probe = reg_probe(a[1]);
		if (!dead_from(lines, labels, j + 1, probe)) continue;
		if (!dead_from(lines, labels, at + 1, probe)) continue;
		let bit = 0;
		while (value >> BigInt(bit) !== 1n) bit++;
		lines[i] = "";
		lines[j] = `${b[1] === "cbz" ? "tbz" : "tbnz"} ${a[2]}, #${bit}, ${b[3]}`;
		changed = true;
	}
	// mov xR, #c ; b L … L: cbz/cbnz xR, T  →  the branch the test would take
	const after_test = new Map<number, string>();
	for (let i = 0; i < lines.length; i++) {
		const mv = MOV_IMM_RE.exec(code(lines[i]));
		if (!mv) continue;
		const j = next_code(i + 1);
		if (j >= lines.length) break;
		const tj = code(lines[j]);
		// The test right after the move: it always goes one way.
		const direct = CB_RE.exec(tj);
		if (direct && direct[2] === mv[1]) {
			const taken = (BigInt(mv[2]) === 0n) === (direct[1] === "cbz");
			const probe = reg_probe(mv[1]);
			if (taken) {
				const target = labels.get(direct[3]);
				if (target === undefined) continue;
				lines[j] = `b ${direct[3]}`;
				if (dead_from(lines, labels, target + 1, probe)) lines[i] = "";
			} else {
				lines[j] = "";
				if (dead_from(lines, labels, j + 1, probe)) lines[i] = "";
			}
			changed = true;
			continue;
		}
		const jump = B_RE.exec(tj);
		const falls = LABEL_RE.exec(tj);
		let at: number | undefined;
		if (jump) at = labels.get(jump[1]);
		else if (falls && labels.get(falls[1]) === j) at = j;
		if (at === undefined) continue;
		let k = at + 1;
		while (k < lines.length && (code(lines[k]) === "" || LABEL_RE.test(code(lines[k])))) k++;
		if (k >= lines.length) continue;
		const test = CB_RE.exec(code(lines[k]));
		if (!test || test[2] !== mv[1]) continue;
		const zero = BigInt(mv[2]) === 0n;
		const taken = zero === (test[1] === "cbz");
		const probe = reg_probe(mv[1]);
		let dest: string;
		let dead: boolean;
		if (taken) {
			const target = labels.get(test[3]);
			if (target === undefined) continue;
			dest = test[3];
			dead = dead_from(lines, labels, target + 1, probe);
		} else {
			const head = LABEL_RE.exec(code(lines[at]));
			if (!head) continue;
			const made = after_test.get(k);
			const name = made ?? `${head[1].startsWith(".") ? "" : "."}${head[1]}_nz`;
			if (made === undefined && (labels.has(name) || twice.has(name))) continue;
			dest = name;
			dead = dead_from(lines, labels, k + 1, probe);
			if (!jump && !dead) continue;
			after_test.set(k, name);
		}
		if (jump) {
			lines[j] = `b ${dest}`;
			if (dead) lines[i] = "";
		} else {
			// Falling into the test: only worth a branch when the move goes.
			if (!dead) continue;
			lines[i] = `b ${dest}`;
		}
		changed = true;
	}
	for (const [k, name] of after_test) lines[k] = `${lines[k]}\n${name}:`;
	return changed ? lines : input;
}
