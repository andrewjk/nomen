/**
 * `&&` / `||` values without branches.
 *
 * A logical expression used as a value (`return code <= 13 || code == 32`)
 * is emitted as a branch per comparison and a load of 1 or 0:
 *
 *     cmp x1, #4                    cmp x1, #4
 *     b.ls .Lcb_0                   mov x16, #32
 *     mov x1, x0                    mov x1, x0
 *     cmp x0, #32                   ccmp x0, x16, #4, hi
 *     b.ne .Lsc_skip_1              cset x0, eq
 *     .Lcb_0:                  →
 *     mov x0, #1
 *     b .Lsc_done_1
 *     .Lsc_skip_1:
 *     mov x0, #0
 *     .Lsc_done_1:
 *
 * `ccmp` compares when the value isn't decided yet, and otherwise sets the
 * flags that say how it was. The straight line can then be copied to its
 * callers (asm_leaf_call_inline.ts), which is most of the point: the `char`
 * tests (`is_ascii_space`, `is_letter`) are called for every byte read.
 *
 * Only a chain where every comparison but the last leaves for the same
 * place (all `&&` or all `||`), at most MAX_TESTS of them, with nothing
 * between them but copies, constants, arithmetic and loads of the function's
 * own frame: those run whether or not the comparison before them decided the
 * value, so they can't fault, and what they write must be dead after it. A
 * single comparison sets the value too.
 *
 * Kill-switch: `set_logical_value_enabled(false)`.
 */

import { dead_from, LABEL_RE, reg_probe } from "./asm_zero_branch.ts";

let logical_value_on = true;

export function set_logical_value_enabled(enabled: boolean): void {
	logical_value_on = enabled;
}

const MAX_TESTS = 3;
const SKIP_RE = /^(\.?L?\.?Lsc)_skip_(\d+):$/;
const CMP_RE = /^cmp ([xw])(\d+), (?:([xw]\d+)|#(\d+))$/;
const B_COND_RE = /^b\.?(eq|ne|lt|le|gt|ge|hi|ls|hs|lo) (\S+)$/;
const CB_RE = /^(cbz|cbnz) ([xw]\d+), (\S+)$/;
const BRANCH_RE = /^(?:b|b\.?[a-z]{2}|cbn?z|tbn?z) (?:.*[ ,])?(\S+)$/;
const MAX_BEFORE = 6;
const FREE_RE =
	/^(?:mov (x\d+), (?:x\d+|#-?\d+)|(?:add|sub|and|orr|eor|lsl|lsr) (x\d+), x\d+, (?:x\d+|#(?:0x)?[\da-fA-F]+)|ldr (x\d+), \[x29(?:, #\d+)?\])$/;

const INVERSE: Record<string, string> = {
	eq: "ne",
	ne: "eq",
	lt: "ge",
	ge: "lt",
	le: "gt",
	gt: "le",
	lo: "hs",
	hs: "lo",
	ls: "hi",
	hi: "ls",
};
/** Flags (NZCV) for which each condition holds. */
const HOLDS: Record<string, number> = {
	eq: 4,
	ne: 0,
	lt: 8,
	ge: 0,
	le: 4,
	gt: 0,
	lo: 0,
	hs: 2,
	ls: 0,
	hi: 2,
};

interface Test {
	/** Its first line and its branch, as line numbers. */
	from: number;
	branch: number;
	/** What it runs before comparing. */
	before: string[];
	/** The compare's operands: a register, and a register or a constant. */
	left: string;
	right: string | number;
	/** The condition it leaves on, and where to. */
	leaves: string;
	target: string;
}

function code(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

/** logical_value over lines: returns `input` itself when nothing changed. */
export function logical_value_lines(input: string[]): string[] {
	if (!logical_value_on || !input.some((l) => l.includes("Lsc_skip_"))) return input;
	const lines = input.slice();
	const labels = new Map<string, number>();
	const uses = new Map<string, number>();
	for (let i = 0; i < lines.length; i++) {
		const t = code(lines[i]);
		const label = LABEL_RE.exec(t);
		if (label) labels.set(label[1], i);
		const branch = BRANCH_RE.exec(t);
		if (branch) uses.set(branch[1], (uses.get(branch[1]) ?? 0) + 1);
	}
	const previous = (from: number): number => {
		let j = from;
		while (j >= 0 && code(lines[j]) === "") j--;
		return j;
	};
	const next = (from: number): number => {
		let j = from;
		while (j < lines.length && code(lines[j]) === "") j++;
		return j;
	};
	let changed = false;
	for (let i = 0; i < lines.length; i++) {
		const skip_label = SKIP_RE.exec(code(lines[i]));
		if (!skip_label) continue;
		const skip = code(lines[i]).slice(0, -1);
		const done = `${skip_label[1]}_done_${skip_label[2]}`;
		const jump = previous(i - 1);
		const one = previous(jump - 1);
		const zero = next(i + 1);
		const end = next(zero + 1);
		if (one < 0 || end >= lines.length) continue;
		if (code(lines[jump]) !== `b ${done}` || code(lines[one]) !== "mov x0, #1") continue;
		if (code(lines[zero]) !== "mov x0, #0" || code(lines[end]) !== `${done}:`) continue;
		if (uses.get(done) !== 1) continue;
		let at = previous(one - 1);
		const either = LABEL_RE.exec(code(lines[at] ?? ""))?.[1];
		if (either) at = previous(at - 1);

		// The last test leaves for the 0; the ones before it for the 0 (`&&`)
		// or, past the label, for the 1 (`||`).
		const decided = either ?? skip;
		const tests: Test[] = [];
		while (tests.length <= MAX_TESTS) {
			const test = test_before(lines, at, previous);
			if (!test || test.target !== (tests.length ? decided : skip)) break;
			tests.unshift(test);
			at = previous(test.from - 1);
		}
		if (!tests.length || tests.length > MAX_TESTS || (either && tests.length < 2)) continue;
		// Every branch to either label has to be one of these.
		const outer = tests.length - 1;
		if (either ? uses.get(either) !== outer : false) continue;
		if (uses.get(skip) !== (either ? 1 : tests.length)) continue;

		const written = new Set<string>();
		for (const test of tests.slice(1)) {
			for (const line of test.before) {
				const m = FREE_RE.exec(line)!;
				written.add(m[1] ?? m[2] ?? m[3]);
			}
		}
		const big = tests.slice(1).filter((t) => typeof t.right === "number" && t.right > 31);
		if (big.length > 1) continue;
		if (big.length) {
			const named = lines.slice(tests[0].from, end).some((l) => /\b[xw]16\b/.test(l));
			if (named) continue;
			written.add("x16");
		}
		// x0 is the result. x1 and x2 are the emitters' compare operands, and
		// which test wrote them last depends on the path: nothing reads them.
		for (const scratch of ["x0", "x1", "x2"]) written.delete(scratch);
		if ([...written].some((r) => !dead_from(lines, labels, end + 1, reg_probe(r)))) continue;

		const first = tests[0];
		const out = [...first.before, compare(first)];
		for (let k = 1; k < tests.length; k++) {
			const test = tests[k];
			let right = typeof test.right === "number" ? `#${test.right}` : test.right;
			out.push(...test.before);
			if (typeof test.right === "number" && test.right > 31) {
				right = `${test.left[0]}16`;
				out.push(`mov x16, #${test.right}`);
			}
			// When the test before left, so must this one: the last to the
			// value that was decided, one in between for the same place.
			const leaves = k === outer && either ? INVERSE[test.leaves] : test.leaves;
			out.push(`ccmp ${test.left}, ${right}, #${HOLDS[leaves]}, ${INVERSE[tests[k - 1].leaves]}`);
		}
		out.push(`cset x0, ${INVERSE[tests[outer].leaves]}`);
		for (let k = first.from; k <= end; k++) lines[k] = "";
		lines[first.from] = out.join("\n");
		changed = true;
	}
	return changed ? lines.flatMap((l) => (l.includes("\n") ? l.split("\n") : [l])) : input;
}

function compare(test: Test): string {
	return `cmp ${test.left}, ${typeof test.right === "number" ? `#${test.right}` : test.right}`;
}

/** The compare and branch that end at line `at`, and what leads up to them. */
function test_before(
	lines: string[],
	at: number,
	previous: (from: number) => number,
): Test | undefined {
	if (at < 0) return undefined;
	const branch = at;
	let from: number;
	let found: Pick<Test, "left" | "right" | "leaves" | "target">;
	const zero_test = CB_RE.exec(code(lines[at]));
	if (zero_test) {
		const leaves = zero_test[1] === "cbz" ? "eq" : "ne";
		found = { left: zero_test[2], right: 0, leaves, target: zero_test[3] };
		from = at;
	} else {
		const b = B_COND_RE.exec(code(lines[at]));
		from = previous(at - 1);
		const c = b && from >= 0 ? CMP_RE.exec(code(lines[from])) : null;
		if (!b || !c) return undefined;
		const right: string | number = c[3] ?? Number(c[4]);
		found = { left: `${c[1]}${c[2]}`, right, leaves: b[1], target: b[2] };
	}
	const before: string[] = [];
	for (let k = previous(from - 1); k >= 0 && before.length < MAX_BEFORE; k = previous(k - 1)) {
		const t = code(lines[k]);
		if (!FREE_RE.test(t)) break;
		before.unshift(t);
		from = k;
	}
	return { ...found, from, branch, before };
}
