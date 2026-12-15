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
 * - So is a constant array in the text section: a label after a `ret`
 *   or `b` (or after another array) whose lines are data directives, up
 *   to the next `.p2align`. String.nm's float-parsing tables (~2,600
 *   `.quad` lines) followed `parse_int` and lived as long as it did. The
 *   `.quad N` length word before such a label may be the array's header
 *   or the last word of the array above, so it stays unless the units on
 *   both sides of it go.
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
const DATA_RE = /^\.(quad|word|hword|short|byte|long|space|zero|ascii|asciz|string|double|float)\b/;
const HEADER_RE = /^\.quad -?\d+$/;

/** Whether `t` is a label line opening data: `X:` before a data
 *  directive, or `X: .quad …` on one line. */
function data_label(t: string, next: string): boolean {
	const m = LABEL_RE.exec(t);
	if (!m) return false;
	const rest = t.slice(m[0].length).trim();
	return rest === "" ? DATA_RE.test(next) : DATA_RE.test(rest);
}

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
	// Units that are constant arrays, and the shared length words:
	// line → the unit above it.
	const is_data: boolean[] = [];
	const shared = new Map<number, number>();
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
				is_data.push(true);
			} else if (t.startsWith(".p2align") || (LABEL_RE.test(t) && !TABLE_LABEL_RE.test(t))) {
				cur = -1;
			}
		} else if (t.startsWith(".p2align")) {
			// Fall-through from the previous unit: keep extending it.
			let p = i - 1;
			while (p >= 0 && (input[p].trim() === "" || input[p].trim().startsWith(".p2align"))) p--;
			// An array's words don't run into what follows; code after an
			// array (a function's tail past its table) still can.
			const prev = p >= 0 ? input[p].trim() : "";
			const after_words =
				is_data[cur] && (DATA_RE.test(prev) || (LABEL_RE.test(prev) && data_label(prev, "")));
			const falls = cur >= 0 && p >= 0 && !after_words && !ends_flow(input[p]);
			if (!falls) {
				// A constant after its function (`_float_op_1: .double 0.0`)
				// is data too, so the function after it doesn't join it.
				let k = i + 1;
				while (k < n && (input[k].trim() === "" || input[k].trim().startsWith(".p2align"))) k++;
				const first = k < n ? input[k].trim() : "";
				cur = unit_start.length;
				unit_start.push(i);
				unit_end.push(i);
				is_data.push(data_label(first, next_code(input, k)));
			}
		} else if (cur >= 0 && (HEADER_RE.test(t) || LABEL_RE.test(t))) {
			// A constant array after code that can't fall into it (or after
			// another array).
			let p = i - 1;
			while (p >= 0 && input[p].trim() === "") p--;
			const after = is_data[cur] || (p >= 0 && ends_flow(input[p]));
			const next = next_code(input, i);
			let opens: boolean;
			if (HEADER_RE.test(t)) {
				let k = i + 1;
				while (k < n && input[k].trim() === "") k++;
				opens = data_label(next, next_code(input, k));
			} else {
				// The label after a length word already opened with it.
				opens = data_label(t, next) && !shared.has(p);
			}
			if (after && opens) {
				if (HEADER_RE.test(t)) shared.set(i, cur);
				cur = unit_start.length;
				unit_start.push(i);
				unit_end.push(i);
				is_data.push(true);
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
		// A label defined twice is a codegen bug the assembler reports
		// ("symbol already defined"). Pruning would keep only one definition
		// reachable and drop the other, turning that error into a program
		// that silently reads the wrong data: leave the input to fail.
		if (m && owner.has(m[1]) && owner.get(m[1]) !== unit[i]) return input;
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
	// The companion C names symbols without the Mach-O `_` prefix their
	// assembly labels carry (`Thread_int_traits` -> `_Thread_int_traits`).
	for (const m of extra_roots.matchAll(NAME_RE)) {
		mark(m[0]);
		mark(`_${m[0]}`);
	}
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
		if (unit[i] >= 0 && !reached[unit[i]]) {
			const above = shared.get(i);
			if (above === undefined || !reached[above]) continue;
		}
		out.push(input[i]);
	}
	return out;
}
