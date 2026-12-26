/**
 * Unreferenced local-label removal.
 *
 * Structured lowering leaves a label at every construct boundary
 * (`L.while_update_N:`, `Lend_N:`, `L.inline_ret_N:` …) whether or not
 * anything jumps there: about half the labels in a typical program are
 * never named by a branch. The block-local passes that follow treat every
 * label as a join and stop at it, and the in-loop passes refuse a cycle
 * with an inner label — so a dead label costs the forwarding and dead-move
 * work around it.
 *
 * A pure label line (`Lname:` alone on its line) whose name starts with `L`
 * (an assembler-local symbol: never exported, never reached from another
 * object), or an inlined body's `.inline_ret_N` (a method) or
 * `.inline_fn_ret_N` (a free function; asm_local_labels renames both only
 * later), and appears nowhere else in the text as a token is removed.
 * "Nowhere else" is a token scan over every other line — branches, `adr`,
 * `.quad`, raw blocks — so anything that names the label keeps it. A label
 * right after a directive (`.p2align` / `.globl`) is a function entry
 * (`List_Op_reserve:` starts with `L` too) and always stays, so dead
 * functions keep their names.
 *
 * Kill switch: `set_dead_labels_enabled(false)` returns the text unchanged.
 */

let dead_labels_on = true;

export function dead_labels_enabled(): boolean {
	return dead_labels_on;
}

export function set_dead_labels_enabled(enabled: boolean): void {
	dead_labels_on = enabled;
}

const LABEL_RE = /^(L[\w.$]*|\.inline_(?:fn_)?ret_\d+):$/;
const TOKEN_RE = /[A-Za-z_.$][\w.$]*/g;

/** The labels of an `if` (`else_4:`), before asm_local_labels renames them. */
const IF_LABEL_RE = /^((?:else|end)_\d+):$/;

/** drop_dead_labels for the labels of `if`s alone. */
export function drop_dead_if_labels_lines(input: string[]): string[] {
	return drop_dead_labels_lines(input, IF_LABEL_RE);
}

export function drop_dead_labels_lines(input: string[], label_re: RegExp = LABEL_RE): string[] {
	if (!dead_labels_on) return input;
	const refs = new Set<string>();
	const label_at: number[] = [];
	let prev = "";
	for (let i = 0; i < input.length; i++) {
		const t = input[i].trim();
		if (t === "") continue;
		const after_directive = prev.startsWith(".");
		prev = t;
		if (label_re.test(t)) {
			if (!after_directive) label_at.push(i);
			continue;
		}
		for (const m of t.matchAll(TOKEN_RE)) refs.add(m[0]);
	}
	let out: string[] | null = null;
	const seen = new Set<string>();
	for (const i of label_at) {
		const name = label_re.exec(input[i].trim())![1];
		// A duplicated definition is an assembler error either way; leave it.
		if (seen.has(name)) continue;
		seen.add(name);
		if (refs.has(name)) continue;
		out ??= input.slice();
		out[i] = "";
	}
	return out ?? input;
}
