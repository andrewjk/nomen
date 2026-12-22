/**
 * A copy of a loop's step above its header, for the iterations that skip.
 *
 * An `if` around a loop's body jumps over it to the step, which then jumps
 * back to the header: two taken branches for an iteration that did nothing.
 *
 *     L.top:                          b L.top
 *       ldrb w0, [x26, x23]         Lstep_0:
 *       cbnz x0, Lend                 add x23, x23, #1
 *       …body…                        cmp x23, x25
 *     Lend:                    →      b.ge L.end
 *       add x23, x23, #1            L.top:
 *       cmp x23, x25                  ldrb w0, [x26, x23]
 *       b.lt L.top                    cbnz x0, Lstep_0
 *     L.end:                          …body…
 *                                   Lend:
 *                                     add x23, x23, #1
 *                                     cmp x23, x25
 *                                     b.lt L.top
 *                                   L.end:
 *
 * A skip now jumps back to the copy and falls into the header: one taken
 * branch. An iteration that runs the body is as before, and the way in pays
 * one jump over the copy (nsieve's scan over the composites: 6% of the run).
 *
 * The copy is the step's own instructions with the closing branch inverted,
 * so both ways out of it lead where the step's do, with the same registers
 * and flags. Only the target of the skips changes.
 *
 * A loop whose only skips are bounds checks (`b.hs`), which don't skip in
 * practice, is left alone: it would pay the way in for nothing.
 *
 * Runs last, on the final labels: the loop passes know a loop by its shape.
 * Kill-switch: `set_loop_step_copy_enabled(false)`.
 */

let loop_step_copy_on = true;

export function set_loop_step_copy_enabled(enabled: boolean): void {
	loop_step_copy_on = enabled;
}

/** The longest step worth copying, without its closing branch. */
const MAX_STEP = 4;
/** Keeps a retargeted `tbz` well inside its ±32 KB reach. */
const MAX_LOOP_LINES = 2000;

const LABEL_RE = /^(\.?L[\w.$]*):$/;
const BRANCH_RE = /^(b\.\w+|cbn?z \w+,|tbn?z \w+, #\d+,|b) (\.?L[\w.$]*)$/;
const STEP_RE = /^(?:add|sub|cmp|cmn|mov|ldr|lsl|lsr|csel|cinc|csinc|and) /;
const INVERSE: Record<string, string> = {
	eq: "ne",
	ne: "eq",
	lt: "ge",
	ge: "lt",
	gt: "le",
	le: "gt",
	lo: "hs",
	hs: "lo",
	hi: "ls",
	ls: "hi",
	mi: "pl",
	pl: "mi",
};

function code(line: string): string {
	return line.replace(/\/\/.*$/, "").trim();
}

/** The branch op taken exactly when `op` is not, or null. */
function inverse(op: string): string | null {
	if (op.startsWith("b.")) {
		const to = INVERSE[op.slice(2)];
		return to ? `b.${to}` : null;
	}
	const m = /^([ct])b(n?)z( .*)$/.exec(op);
	return m ? `${m[1]}b${m[2] ? "" : "n"}z${m[3]}` : null;
}

/** loop step copy over lines: returns `input` itself when nothing changed. */
export function loop_step_copy_lines(input: string[]): string[] {
	if (!loop_step_copy_on) return input;
	const t = input.map(code);
	const at = new Map<string, number>();
	for (let i = 0; i < t.length; i++) {
		const l = LABEL_RE.exec(t[i]);
		if (l) at.set(l[1], at.has(l[1]) ? -1 : i);
	}
	const before = new Map<number, string[]>();
	const after = new Map<number, string>();
	const retarget = new Map<number, string>();
	let count = 0;
	for (let back = 0; back < t.length; back++) {
		const b = BRANCH_RE.exec(t[back]);
		if (!b || b[1] === "b") continue;
		const head = at.get(b[2]) ?? -1;
		if (head < 0 || head >= back || back - head > MAX_LOOP_LINES || before.has(head)) continue;
		const out_op = inverse(b[1]);
		if (!out_op) continue;
		// The step: straight code between the last label and the branch.
		const step: string[] = [];
		let i = back - 1;
		for (; i > head && !t[i].endsWith(":"); i--) {
			if (t[i] === "") continue;
			if (!STEP_RE.test(t[i]) || step.length === MAX_STEP) break;
			step.unshift(input[i]);
		}
		if (i <= head || step.length === 0) continue;
		const labels = new Set<string>();
		for (; i > head && (t[i] === "" || t[i].endsWith(":")); i--) {
			const l = LABEL_RE.exec(t[i]);
			if (l && at.get(l[1]) === i) labels.add(l[1]);
		}
		const skips: number[] = [];
		let pays = false;
		for (let k = head + 1; k <= i; k++) {
			const s = BRANCH_RE.exec(t[k]);
			if (!s || !labels.has(s[2])) continue;
			skips.push(k);
			if (s[1] !== "b" && s[1] !== "b.hs") pays = true;
		}
		if (!pays) continue;
		// Past the loop: the label there, or a new one.
		const prefix = b[2].startsWith(".") ? ".L" : "L";
		const id = count++;
		let next = back + 1;
		while (next < t.length && t[next] === "") next++;
		const end = LABEL_RE.exec(t[next] ?? "");
		let exit = end && at.get(end[1]) === next ? end[1] : undefined;
		if (!exit) {
			exit = `${prefix}step_end_${id}`;
			after.set(back, `${exit}:`);
		}
		const name = `${prefix}step_${id}`;
		before.set(head, [`b ${b[2]}`, `${name}:`, ...step, `${out_op} ${exit}`]);
		for (const k of skips) {
			const s = BRANCH_RE.exec(t[k])!;
			retarget.set(k, `${s[1]} ${name}`);
		}
	}
	if (before.size === 0) return input;
	const out: string[] = [];
	for (let i = 0; i < input.length; i++) {
		const copy = before.get(i);
		if (copy) for (const l of copy) out.push(l);
		out.push(retarget.get(i) ?? input[i]);
		const label = after.get(i);
		if (label) out.push(label);
	}
	return out;
}
