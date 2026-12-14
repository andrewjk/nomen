/**
 * Unreachable-function pruning.
 *
 * A program's assembly carries every library function the build emitted —
 * helloworld alone had ~190 (`int_parse`, `uint64_to_string`, …) — and
 * every later pass analyzes all of them. This pass keeps only what `main`
 * can reach, before the optimization pipeline runs.
 *
 * - A function unit runs from a text-section `.p2align` to the next
 *   `.p2align` or section directive. A unit whose last instruction can fall
 *   through (no `ret`, `b` or `br`) is merged with the next unit, so a
 *   fall-through edge is never cut.
 * - A trait table in a data section (`_T_traits:` or `_T_Copyable_funcs:`
 *   and its `.quad` words, with the `.p2align` before it) is a unit too:
 *   a type's tables name all its methods, and its methods name the tables
 *   (a constructor stores `_T_traits`), so as roots they kept every
 *   method of every monomorph the build emitted — helloworld carried all
 *   of `List<string>` that way.
 * - Everything else outside function units (data, file-scope code) is a root,
 *   as are the units defining `main`, any label the caller marks (the
 *   program's own functions: only library code is pruned), and any name
 *   the companion C text mentions (it may call back into the assembly).
 * - A unit reaches every unit whose labels it names (calls, branches,
 *   `adr`/`adrp` and `.quad` references alike). Comments count too: a
 *   spurious keep is harmless.
 *
 * Programs without `main` (libraries, split builds) are returned unchanged.
 * Kill switch: `set_prune_functions_enabled(false)`.
 */

let enabled = true;

export function set_prune_functions_enabled(on: boolean): void {
	enabled = on;
}

const LABEL_RE = /^([A-Za-z_.$][\w.$]*):/;
const NAME_RE = /[A-Za-z_.$][\w.$]*/g;
const SECTION_RE = /^\.(data|text|section|cstring|const|bss)\b/;
const TRANSFER_RE = /^(ret|b|br)\b(?!\.)/;
const TABLE_LABEL_RE = /^_?[\w.$]+_(?:traits|funcs):$/;

/** The next non-blank line after `i`, trimmed ("" past the end). */
function next_code(input: string[], i: number): string {
	for (let k = i + 1; k < input.length; k++) {
		const t = input[k].trim();
		if (t !== "") return t;
	}
	return "";
}

/** Whether a line's last instruction ends control flow. */
function ends_flow(line: string): boolean {
	const parts = line.split("\n");
	for (let k = parts.length - 1; k >= 0; k--) {
		const c = parts[k].indexOf("//");
		const t = (c < 0 ? parts[k] : parts[k].slice(0, c)).trim();
		if (t === "") continue;
		return TRANSFER_RE.test(t);
	}
	return false;
}

export function prune_unreachable_functions_lines(
	input: string[],
	extra_roots = "",
	is_root: (label: string) => boolean = () => false,
): string[] {
	if (!enabled) return input;
	const n = input.length;
	// unit[i]: the function unit holding line i, or -1 outside any.
	const unit = new Int32Array(n).fill(-1);
	const unit_start: number[] = [];
	const unit_end: number[] = [];
	let in_text = true;
	let cur = -1;
	for (let i = 0; i < n; i++) {
		const t = input[i].trim();
		const sec = SECTION_RE.exec(t);
		if (sec) {
			in_text = sec[1] === "text";
			cur = -1;
		} else if (!in_text) {
			// A trait table: its `.p2align`, label and words, up to the next
			// label, alignment or section.
			if (t.startsWith(".p2align") && TABLE_LABEL_RE.test(next_code(input, i))) {
				cur = unit_start.length;
				unit_start.push(i);
				unit_end.push(i);
			} else if (t.startsWith(".p2align") || (LABEL_RE.test(t) && !TABLE_LABEL_RE.test(t))) {
				cur = -1;
			}
		} else if (t.startsWith(".p2align") && in_text) {
			// Fall-through from the previous unit: keep extending it.
			let p = i - 1;
			while (p >= 0 && input[p].trim() === "") p--;
			const falls = cur >= 0 && p >= 0 && !ends_flow(input[p]);
			if (!falls) {
				cur = unit_start.length;
				unit_start.push(i);
				unit_end.push(i);
			}
		}
		if (cur >= 0 && !sec) {
			unit[i] = cur;
			unit_end[cur] = i;
		}
	}
	const units = unit_start.length;
	if (units === 0) return input;
	// Labels → defining unit (-1: outside any unit).
	const owner = new Map<string, number>();
	for (let i = 0; i < n; i++) {
		const m = LABEL_RE.exec(input[i].trim());
		if (m) owner.set(m[1], unit[i]);
		// `_main = main` style aliases define their left side too.
		const a = /^([\w.$]+) = [\w.$]+$/.exec(input[i].trim());
		if (a) owner.set(a[1], unit[i]);
	}
	if (!owner.has("main") && !owner.has("_main")) return input;
	const reached = new Uint8Array(units);
	const stack: number[] = [];
	const mark = (name: string): void => {
		const u = owner.get(name);
		if (u === undefined || u < 0 || reached[u]) return;
		reached[u] = 1;
		stack.push(u);
	};
	const mark_names = (text: string): void => {
		for (const m of text.matchAll(NAME_RE)) mark(m[0]);
	};
	mark("main");
	mark("_main");
	for (const name of owner.keys()) if (is_root(name)) mark(name);
	mark_names(extra_roots);
	for (let i = 0; i < n; i++) if (unit[i] < 0) mark_names(input[i]);
	while (stack.length > 0) {
		const u = stack.pop()!;
		for (let i = unit_start[u]; i <= unit_end[u]; i++) mark_names(input[i]);
	}
	let all = true;
	for (let u = 0; u < units; u++) if (!reached[u]) all = false;
	if (all) return input;
	const out: string[] = [];
	for (let i = 0; i < n; i++) {
		if (unit[i] >= 0 && !reached[unit[i]]) continue;
		out.push(input[i]);
	}
	return out;
}
