/**
 * Loads a register pair straight into the registers it is moved to:
 *
 *     ldp x0, x1, [x29, #96]            ldp x2, x3, [x29, #96]
 *     mov x2, x0                   →    ldp x0, x1, [x29, #112]
 *     mov x3, x1
 *     ldp x0, x1, [x29, #112]
 *
 * This is how a string operator's right operand reaches its argument
 * registers (build_operation_node.ts): it is built in (x0, x1), like every
 * string value, and moved on before the left one is loaded there. With the
 * left operand's registers no longer overwritten in between, its own trip
 * through the stack forwards too (asm_store_forward.ts).
 *
 * Applies only when the very next instructions overwrite both source
 * registers without reading them, so nothing else can see the change.
 */

const LOAD_RE = /^ldp (x\d+), (x\d+), (\[[^\]]*\])$/;
const MOVE_RE = /^mov (x\d+), (x\d+)$/;

let enabled = true;

export function set_pair_load_rename_enabled(value: boolean): void {
	enabled = value;
}

function text_of(line: string): string {
	const at = line.indexOf("//");
	return (at < 0 ? line : line.slice(0, at)).trim();
}

export function pair_load_rename_lines(lines: string[]): string[] {
	if (!enabled) return lines;
	let out: string[] | null = null;
	/** The index of the next instruction after `i` (labels included). */
	const next = (i: number): number => {
		do i++;
		while (i < lines.length && text_of(lines[i]) === "");
		return i;
	};
	for (let i = 0; i < lines.length; i++) {
		if (!lines[i].includes("ldp x")) continue;
		const load = LOAD_RE.exec(text_of(lines[i]));
		if (!load) continue;
		const [, a, b, address] = load;
		const first = next(i);
		const second = next(first);
		const after = next(second);
		if (after >= lines.length) continue;
		const m1 = MOVE_RE.exec(text_of(lines[first]));
		const m2 = MOVE_RE.exec(text_of(lines[second]));
		if (!m1 || !m2 || m1[2] !== a || m2[2] !== b) continue;
		const [c, d] = [m1[1], m2[1]];
		if (new Set([a, b, c, d]).size !== 4) continue;
		if (!overwrites(lines, after, next, a, b)) continue;
		out ??= [...lines];
		out[i] = `ldp ${c}, ${d}, ${address}`;
		out[first] = "";
		out[second] = "";
	}
	return out ?? lines;
}

/** Whether the instructions from `i` write both `a` and `b` before anything
 *  reads either: a pair load, or two moves, from other registers. */
function overwrites(
	lines: string[],
	i: number,
	next: (i: number) => number,
	a: string,
	b: string,
): boolean {
	const load = LOAD_RE.exec(text_of(lines[i]));
	if (load) return load[1] === a && load[2] === b && !new RegExp(`\\b(${a}|${b})\\b`).test(load[3]);
	const j = next(i);
	if (j >= lines.length) return false;
	const m1 = MOVE_RE.exec(text_of(lines[i]));
	const m2 = MOVE_RE.exec(text_of(lines[j]));
	if (!m1 || !m2) return false;
	return m1[1] === a && m2[1] === b && ![a, b].includes(m1[2]) && ![a, b].includes(m2[2]);
}
