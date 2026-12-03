/**
 * Whole-program line splitting shared across the asm passes.
 *
 * Each pass takes the program as text and returns text, and nearly every
 * one starts with `code.split("\n")` and ends with `lines.join("\n")`: on a
 * 30k-line program those round trips were ~10% of the build. This keeps the
 * last whole-program text next to its lines, so the next pass's split is a
 * copy of the cached lines, and a pass that changed nothing hands back the
 * cached text without joining.
 *
 * Both helpers return exactly what `split("\n")` / `join("\n")` would: the
 * cache only ever holds a text with its own split, and a fresh array is
 * handed out each time (passes mutate their lines). Lines holding a newline
 * (a pass that splices several lines into one entry) are never cached,
 * since their join would split differently.
 */

/** Below this many lines a split is cheap and not worth evicting the
 *  whole-program entry for. */
const MIN_CACHED_LINES = 1000;

let cached_code: string | undefined;
let cached_lines: string[] | undefined;

/** `code.split("\n")`, from the cache when `code` is the cached text. */
export function split_lines(code: string): string[] {
	if (cached_lines !== undefined && code === cached_code) return cached_lines.slice();
	const lines = code.split("\n");
	if (lines.length >= MIN_CACHED_LINES) {
		cached_code = code;
		cached_lines = lines.slice();
	}
	return lines;
}

/** `lines.join("\n")`, without joining when `lines` is the cached text's
 *  split unchanged. */
export function join_lines(lines: string[]): string {
	if (lines.length < MIN_CACHED_LINES) return lines.join("\n");
	if (cached_lines !== undefined && lines.length === cached_lines.length) {
		let same = true;
		for (let i = 0; i < lines.length; i++) {
			if (lines[i] !== cached_lines[i]) {
				same = false;
				break;
			}
		}
		if (same) return cached_code!;
	}
	const code = lines.join("\n");
	for (const line of lines) {
		if (line.includes("\n")) return code;
	}
	cached_code = code;
	cached_lines = lines.slice();
	return code;
}
