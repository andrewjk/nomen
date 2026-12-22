/**
 * No weak-handle checks in a program that makes no weak handles.
 *
 * Every class destroy tests the WeakHandle registry before it runs
 * (emit_weak_invalidate_a64, frameless_wrapper_destroy):
 *
 *     Box_Node_destroy:
 *     adrp x9, ___nomen_weak_slots@PAGE
 *     add x9, x9, ___nomen_weak_slots@PAGEOFF
 *     ldr x9, [x9]
 *     cbz x9, .Lnoweak_Box_Node_destroy
 *     …                                      (the invalidate call)
 *     .Lnoweak_Box_Node_destroy:
 *     b Node_destroy
 *
 * The registry only exists once something registers a handle. In a whole
 * program where nothing does it stays NULL and the `cbz` is always taken, so
 * the lines from the `adrp` to the label go. A destroy left with nothing but
 * a jump is then called at its target: `bl Node_destroy`.
 *
 * The caller decides that nothing registers (registers_weak_handles over the
 * asm and all of the program's C); a split build keeps the checks, since its
 * other half may register. The C backend's counterpart is
 * drop_unneeded_weak_invalidates in build.ts.
 */

const SLOTS = "adrp x9, ___nomen_weak_slots@PAGE";
const SKIP_RE = /^cbz x9, (\.Lnoweak_([\w.$]+))$/;
const JUMP_RE = /^b ([A-Za-z_][\w.$]*)$/;
const CALL_RE = /^(\s*)bl ([A-Za-z_][\w.$]*)$/;

function code(line: string): string {
	return line.replace(/\/\/.*$/, "").trim();
}

/** Whether C or asm text registers a weak handle (its definition and
 *  declarations, `__nomen_weak_register(void *obj)`, don't count). */
export function registers_weak_handles(text: string): boolean {
	return /__nomen_weak_register\((?!void \*obj\))|bl _*nomen_weak_register\b/.test(text);
}

/** Drops each guard, and calls the destroys that leaves as a jump at their
 *  target. Returns `input` itself when there is no guard. */
export function drop_weak_guards_lines(input: string[]): string[] {
	const out: string[] = [];
	const targets = new Map<string, string>();
	let changed = false;
	for (let i = 0; i < input.length; i++) {
		if (code(input[i]) !== SLOTS) {
			out.push(input[i]);
			continue;
		}
		const skip = SKIP_RE.exec(code(input[i + 3] ?? ""));
		const end = skip ? input.findIndex((l, k) => k > i && code(l) === `${skip[1]}:`) : -1;
		if (!skip || end < 0) {
			out.push(input[i]);
			continue;
		}
		changed = true;
		i = end;
		// A jump right after the guard is the whole function only when nothing
		// but the label and its exports came before the guard.
		let next = end + 1;
		while (next < input.length && code(input[next]) === "") next++;
		const jump = JUMP_RE.exec(code(input[next] ?? ""));
		if (!jump) continue;
		let above = out.length - 1;
		while (above >= 0 && /^$|^\.globl | = /.test(code(out[above]))) above--;
		if (above >= 0 && code(out[above]) === `${skip[2]}:`) targets.set(skip[2], jump[1]);
	}
	if (!changed) return input;
	if (targets.size === 0) return out;
	return out.map((l) => {
		const m = CALL_RE.exec(l);
		if (!m) return l;
		let to = m[2];
		for (let hops = 0; targets.has(to) && hops < targets.size; hops++) to = targets.get(to)!;
		return to === m[2] ? l : `${m[1]}bl ${to}`;
	});
}
