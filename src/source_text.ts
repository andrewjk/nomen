/**
 * What depends on how the compiler's own strings are stored: UTF-16 here,
 * UTF-8 in the Nomen port, which has its own version of each of these
 * (compiler/tools/translate/overrides/source_text.nm).
 */

/** The UTF-8 bytes of the character at `i`. */
export function utf8_bytes_at(text: string, i: number): number[] {
	const cp = text.codePointAt(i) ?? 0;
	if (cp < 0x80) return [cp];
	if (cp < 0x800) return [0xc0 | (cp >> 6), 0x80 | (cp & 0x3f)];
	if (cp < 0x10000) {
		return [0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f)];
	}
	return [
		0xf0 | (cp >> 18),
		0x80 | ((cp >> 12) & 0x3f),
		0x80 | ((cp >> 6) & 0x3f),
		0x80 | (cp & 0x3f),
	];
}

/** How many of the string's own units the bytes `utf8_bytes_at` gave take up. */
export function units_of(bytes: number[]): number {
	return bytes.length === 4 ? 2 : 1;
}

/** How many units a character in a char literal takes up: it holds a single one. */
export function char_width(_text: string, _i: number): number {
	return 1;
}

/** The code of the only character of `text`, if it has just one. */
export function only_char_code(text: string): number | undefined {
	return text.length === 1 ? text.charCodeAt(0) : undefined;
}

/** How many columns there are from `start` to `end`. */
export function columns_between(_source: string, start: number, end: number): number {
	return end - start;
}
