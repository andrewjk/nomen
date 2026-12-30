/**
 * Unreachable-function pruning for the C backend (the twin of
 * build_aarch64/asm_prune_functions.ts).
 *
 * A whole program's C carries every library function the build emitted —
 * pidigits had 425, of which `main` reaches about 160 (`float_parse`,
 * `BigInt.pow_to`, the unused `List<string>` methods, …). They are external
 * definitions, so clang must optimize every one of them at -O3: dropping
 * them nearly halves its time. This pass keeps only what `main` can reach.
 *
 * - A unit is a file-scope, non-`static` function definition (its header
 *   line, then `{` on the next line, through the brace that closes it) or a
 *   one-line trait table (`void *_T_traits[] = {…};`,
 *   `void *_T_Copyable_funcs[] = {…};`). `static` definitions are left to
 *   clang, which drops the unused ones itself.
 * - Roots: the units defining `main` and any name the caller marks (the
 *   program's own functions — only library code is pruned); every other
 *   line of the code; the extra text the caller passes (the companion's
 *   C, which may call into the program); and the headers, except their
 *   file-scope prototypes (a prototype names a function without using it).
 * - A unit reaches every unit whose name it mentions. String literals and
 *   comments count too: a spurious keep is harmless.
 *
 * Code without a `main` definition (libraries, split builds) is returned
 * unchanged. Kill switch: `set_prune_c_functions_enabled(false)`.
 */

let enabled = true;

export function set_prune_c_functions_enabled(on: boolean): void {
	enabled = on;
}

const NAME_RE = /[A-Za-z_]\w*/g;
// String and character literals and comments, so their braces and
// semicolons don't move the depth count.
const LITERAL_RE =
	/"[^"\\\n]*(?:\\.[^"\\\n]*)*"|'[^'\\\n]*(?:\\.[^'\\\n]*)*'|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
const HEADER_RE = /^[A-Za-z_][\w \t*]*\(.*\)\s*$/;
const TABLE_RE = /^void \*(_\w+_(?:traits|funcs))\[\] = \{.*\};$/;
const PROTOTYPE_RE = /^[A-Za-z_][\w \t*]*\b[A-Za-z_]\w*\s*\(.*\)\s*;$/;
const CONTROL_RE = /^(if|for|while|switch|else|do|return|case)\b/;

/** The text with literals and comments blanked to spaces (same length per
 *  line, so line-by-line brace counts stay aligned). */
function blank_literals(text: string): string {
	return text.replace(LITERAL_RE, (m) => m.replace(/[^\n]/g, " "));
}

/** Net `{` minus `}` on a blanked line. */
function brace_delta(line: string): number {
	let d = 0;
	for (const ch of line) {
		if (ch === "{") d++;
		else if (ch === "}") d--;
	}
	return d;
}

/**
 * Each blanked line's net braces, counting one arm of an `#if`: at `#else`
 * the depth goes back to what it was at the `#if`. Arms that each open the
 * same brace (`#ifdef X` / `if (a) {` / `#else` / `if (b) {` / `#endif`)
 * would otherwise leave the rest of the text one level too deep, with every
 * prototype in it taken for a use.
 */
function brace_deltas(blanked: string[]): number[] {
	let depth = 0;
	const at_if: number[] = [];
	return blanked.map((line) => {
		const directive = /^\s*#\s*(if|el|endif)/.exec(line)?.[1];
		let delta = directive ? 0 : brace_delta(line);
		if (directive === "if") at_if.push(depth);
		else if (directive === "el") delta = (at_if.at(-1) ?? depth) - depth;
		else if (directive === "endif") at_if.pop();
		depth += delta;
		return delta;
	});
}

/** The function name in a definition header: the identifier right before
 *  the parameter list that closes the line. */
function header_name(header: string): string | null {
	const close = header.lastIndexOf(")");
	if (close < 0) return null;
	let depth = 0;
	for (let i = close; i >= 0; i--) {
		const ch = header[i];
		if (ch === ")") depth++;
		else if (ch === "(") {
			depth--;
			if (depth === 0) {
				const m = /([A-Za-z_]\w*)\s*$/.exec(header.slice(0, i));
				return m ? m[1] : null;
			}
		}
	}
	return null;
}

/** The headers' text that may use a function: everything but file-scope
 *  prototypes. */
function header_roots(headers: string): string {
	const lines = headers.split("\n");
	const blanked = blank_literals(headers).split("\n");
	const deltas = brace_deltas(blanked);
	const out: string[] = [];
	let depth = 0;
	for (let i = 0; i < lines.length; i++) {
		const t = blanked[i].trim();
		const proto = depth === 0 && PROTOTYPE_RE.test(t) && !CONTROL_RE.test(t);
		if (!proto) out.push(lines[i]);
		depth += deltas[i];
	}
	return out.join("\n");
}

export function prune_unreachable_c_functions(
	code: string,
	headers: string,
	extra_roots = "",
	is_root: (name: string) => boolean = () => false,
): string {
	if (!enabled) return code;
	const lines = code.split("\n");
	const blanked = blank_literals(code).split("\n");
	const deltas = brace_deltas(blanked);
	const n = lines.length;
	// unit_of[i]: the unit holding line i, or -1 for root text.
	const unit_of = new Int32Array(n).fill(-1);
	const names: string[] = [];
	let depth = 0;
	let has_main = false;
	for (let i = 0; i < n; i++) {
		if (depth === 0) {
			const t = blanked[i];
			const table = TABLE_RE.exec(lines[i]);
			if (table) {
				unit_of[i] = names.length;
				names.push(table[1]);
				continue;
			}
			if (
				HEADER_RE.test(t) &&
				!t.startsWith("static") &&
				!t.startsWith("typedef") &&
				!CONTROL_RE.test(t) &&
				i + 1 < n &&
				blanked[i + 1].trim() === "{"
			) {
				const name = header_name(t);
				if (name) {
					// The definition runs to the brace that closes its body.
					let d = 0;
					let j = i + 1;
					for (; j < n; j++) {
						d += deltas[j];
						if (d === 0) break;
					}
					if (j < n) {
						const u = names.length;
						names.push(name);
						if (name === "main") has_main = true;
						for (let k = i; k <= j; k++) unit_of[k] = u;
						i = j;
						continue;
					}
				}
			}
		}
		depth += deltas[i];
		if (depth < 0) depth = 0;
	}
	if (!has_main || names.length === 0) return code;

	const by_name = new Map<string, number[]>();
	names.forEach((name, u) => {
		const list = by_name.get(name);
		if (list) list.push(u);
		else by_name.set(name, [u]);
	});
	// The names each unit mentions, and the root text's.
	const refs: Set<string>[] = names.map(() => new Set());
	const root_names = new Set<string>();
	const add_names = (text: string, into: Set<string>): void => {
		for (const m of text.matchAll(NAME_RE)) if (by_name.has(m[0])) into.add(m[0]);
	};
	for (let i = 0; i < n; i++) {
		const u = unit_of[i];
		add_names(lines[i], u < 0 ? root_names : refs[u]);
	}
	add_names(extra_roots, root_names);
	add_names(header_roots(headers), root_names);

	const live = new Uint8Array(names.length);
	const work: number[] = [];
	const mark = (u: number): void => {
		if (!live[u]) {
			live[u] = 1;
			work.push(u);
		}
	};
	names.forEach((name, u) => {
		if (name === "main" || is_root(name)) mark(u);
	});
	for (const name of root_names) for (const u of by_name.get(name) ?? []) mark(u);
	while (work.length > 0) {
		const u = work.pop()!;
		// A unit's own name in its body (recursion) needs no edge.
		for (const name of refs[u]) for (const v of by_name.get(name) ?? []) mark(v);
	}
	if (live.every((x) => x === 1)) return code;
	const out: string[] = [];
	for (let i = 0; i < n; i++) {
		const u = unit_of[i];
		if (u < 0 || live[u]) out.push(lines[i]);
	}
	return out.join("\n");
}
