import { is_raw_directive_at, scan_raw_body_end } from "./raw_block.ts";
import { char_width } from "./source_text.ts";
import type Token from "./types/Token.ts";

export const COMPOUND_SYMBOLS = [
	// Relational
	"==",
	"!=",
	">=",
	"<=",
	// Bitwise
	">>",
	"<<",
	// Logical
	"&&",
	"||",
	// Null coalescing / nullable chaining
	"??",
	"?.",
	// Result coalescing (ERRORS_PLAN): `result !! fallback` — the `T ! E`
	// sibling of `??`. Retires literal double-negation (`!!x` no longer
	// lexes as two `!` tokens); `!` stays unary logical-not everywhere else.
	"!!",
	// Assignment
	"+=",
	"-=",
	"*=",
	"/=",
	"%=",
	// Range
	"..",
	// Namespace path
	"::",
	// Type
	"->",
	"=>",
];

export const LONG_COMPOUND_SYMBOLS = [
	// Variadic
	"...",
	// Inclusive range (patterns only)
	"..=",
];

interface TokenizeStatus {
	i: number;
	start: number;
	tokens: Token[];
	/** Set by consume_string when the string it just scanned never closed. */
	unterminated?: boolean;
	/** Every block comment's extent, when the caller asked for them. */
	block_comments?: BlockComment[];
}

/**
 * A `/* ... *\/` comment's extent. `nested_at` is the first `/*` inside it
 * (block comments nest, so an inner opener needs its own close); `closed` is
 * false when the input ended first.
 */
export interface BlockComment {
	start: number;
	end: number;
	closed: boolean;
	nested_at?: number;
}

export default function tokenize(
	input: string,
	preserve_source = false,
	block_comments?: BlockComment[],
): Token[] {
	let status: TokenizeStatus = {
		i: 0,
		start: 0,
		tokens: [],
		block_comments,
	};

	for (status.i = 0; status.i < input.length; status.i++) {
		if (!is_word_char(input, status.i)) {
			// A signed exponent with no decimal point (`1e-5`): the word so far
			// is `1e`, so take the sign and its digits into the number.
			if (
				(input[status.i] === "+" || input[status.i] === "-") &&
				/^\d+[eE]$/.test(input.substring(status.start, status.i)) &&
				is_number_char(input, status.i + 1)
			) {
				continue;
			}
			// Add the previous word
			if (status.i > status.start) {
				let value = input.substring(status.start, status.i);
				status.tokens.push({ value, i: status.start });
			}

			// Add the current symbol (and potentially a little more)
			if (is_whitespace(input[status.i])) {
				if (preserve_source) {
					let value = input[status.i];
					status.tokens.push({ value, i: status.start });
				}
			} else {
				let value = input[status.i];
				// `#raw` — a raw code block (C / assembly spliced verbatim).
				// The tokenizer isolates the whole construct: `#`, `raw`, an
				// optional `("dialect", "scope")` argument list tokenized
				// normally, the opening `{`, a `raw` marker + the BODY as one
				// token, and the closing `}`. The parser (parse_raw) consumes
				// them. The body scan is brace-aware (strings/comments are
				// stepped over — see src/raw_block.ts).
				if (value === "#" && is_raw_directive_at(input, status.i)) {
					const directive_start = status.i;
					status.tokens.push({ value: "#", i: directive_start });
					status.tokens.push({ value: "raw", i: directive_start + 1 });
					let k = directive_start + 4;
					const skip_space = () => {
						while (k < input.length && is_whitespace_char(input, k)) k++;
					};
					skip_space();
					if (input[k] === "(") {
						status.tokens.push({ value: "(", i: k });
						k++;
						while (k < input.length && input[k] !== ")") {
							if (is_whitespace_char(input, k)) {
								k++;
								continue;
							}
							if (input[k] === '"') {
								// A plain literal (`"c"`, `"file"`): no interpolation
								// can appear in a #raw argument.
								const quote_start = k;
								k++;
								while (k < input.length && input[k] !== '"') {
									if (input[k] === "\\") k++;
									k++;
								}
								if (k < input.length) k++;
								status.tokens.push({ value: input.substring(quote_start, k), i: quote_start });
								continue;
							}
							if (input[k] === ",") {
								status.tokens.push({ value: ",", i: k });
								k++;
								continue;
							}
							if (is_word_char(input, k)) {
								const word_start = k;
								while (k < input.length && is_word_char(input, k)) k++;
								status.tokens.push({ value: input.substring(word_start, k), i: word_start });
								continue;
							}
							// Unknown argument character: let the parser report it
							// via a token it can see rather than looping here.
							status.tokens.push({ value: input[k], i: k });
							k++;
						}
						if (k < input.length) {
							status.tokens.push({ value: ")", i: k });
							k++;
						}
					}
					skip_space();
					if (input[k] === "{") {
						status.tokens.push({ value: "{", i: k });
						const body_start = k + 1;
						const close = scan_raw_body_end(input, body_start);
						const body = input.substring(body_start, close);
						// The marker shares the body's offset, mirroring the
						// historic fence marker the parser keys on.
						status.tokens.push({ value: "raw", i: body_start });
						status.tokens.push({ value: body, i: body_start });
						if (close < input.length) status.tokens.push({ value: "}", i: close });
						status.i = close;
						status.start = status.i + 1;
						continue;
					}
					// No `{`: leave the opener tokens in place; parse_raw
					// reports the missing brace.
					status.i = k - 1;
					status.start = status.i + 1;
					continue;
				}
				// The symbol's own offset. `status.start` still names the last
				// WORD's start here, so pushing with it stamped every
				// word-adjacent symbol with the wrong position (a `)` right
				// after `nothing` reported nothing's offset) — which left
				// symbol-anchored errors and editor offsets one token behind.
				const symbol_start = status.i;
				if (value === '"') {
					// It's a string -- process until the next quote, including interpolations
					let end = consume_string(input, status);
					value = normalize_multiline_string(input.substring(status.i, end));
					status.i = end - 1;
				} else if (value === "'") {
					// It's a char literal -- e.g. 'h'. An escape pair ('\\',
					// '\n', '\'') or hex escape ('\xNN') is consumed as a
					// unit and left raw for downstream decoding — the old
					// fixed-width check mis-scanned any of those into stray
					// backslash tokens.
					let k = status.i + 1;
					if (input[k] === "\\") {
						k++;
						if (input[k] === "x") {
							k++;
							while (k < input.length && /[0-9a-fA-F]/.test(input[k])) k++;
						} else {
							k++;
						}
					} else {
						k += char_width(input, k);
					}
					if (input[k] === "'") {
						value = input.substring(status.i, k + 1);
						status.i = k;
					}
				} else if (value === "/" && input[status.i + 1] === "/") {
					// A file marker (`// file://<abs path>`) at the start of a
					// line: the joiner and the library builder inject one
					// before each concatenated file's source, and the parser
					// attributes every declaration to the file — and
					// namespace — it came from (docs/SCOPING.md). Emit a
					// marker token carrying the path instead of dropping the
					// comment. The formatter (preserve_source) keeps it a
					// plain comment.
					if (
						!preserve_source &&
						(status.i === 0 || input[status.i - 1] === "\n") &&
						input.startsWith("// file://", status.i)
					) {
						const path_start = status.i + "// file://".length;
						let line_end = input.indexOf("\n", path_start);
						if (line_end === -1) line_end = input.length;
						status.tokens.push({
							value: "file_marker",
							i: status.i,
							file: input.substring(path_start, line_end).trim(),
						});
						status.i = line_end - 1;
						status.start = line_end;
						continue;
					}
					// It's a one-line comment -- process until the newline
					let end = consume_comment(input, status);
					if (!preserve_source) {
						status.i = end - 1;
						status.start = status.i + 1;
						continue;
					}
					value = input.substring(status.i, end);
					status.i = end - 1;
				} else if (value === "/" && input[status.i + 1] === "*") {
					// It's a block comment -- process until the close, handling nested comments
					let end = consume_block_comment(input, status);
					if (!preserve_source) {
						status.i = end - 1;
						status.start = status.i + 1;
						continue;
					}
					value = input.substring(status.i, end);
					status.i = end - 1;
				} else if (LONG_COMPOUND_SYMBOLS.includes(input.substring(status.i, status.i + 3))) {
					// It's a compound symbol
					value = input.substring(status.i, status.i + 3);
					status.i += 2;
				} else if (COMPOUND_SYMBOLS.includes(input.substring(status.i, status.i + 2))) {
					// It's a compound symbol
					value = input.substring(status.i, status.i + 2);
					status.i += 1;
				} else if (value === "+" || value === "-") {
					// It might be a sign, include any numbers afterwards
					let j = status.i + 1;
					// A sign may precede a hex/octal/binary literal: `-0xFF`, `+0b101`.
					const prefix = input.substring(j, j + 2);
					if (prefix === "0x" || prefix === "0X") {
						j += 2;
						for (; j < input.length; j++) {
							if (!is_hex_char(input, j)) break;
						}
					} else if (prefix === "0o" || prefix === "0O") {
						j += 2;
						for (; j < input.length; j++) {
							if (!is_octal_char(input, j)) break;
						}
					} else if (prefix === "0b" || prefix === "0B") {
						j += 2;
						for (; j < input.length; j++) {
							if (!is_binary_char(input, j)) break;
						}
					} else {
						for (; j < input.length; j++) {
							if (!is_number_char(input, j)) {
								break;
							}
						}
						// Check for decimal part
						if (
							j < input.length &&
							input[j] === "." &&
							j + 1 < input.length &&
							is_number_char(input, j + 1)
						) {
							j++;
							for (; j < input.length; j++) {
								if (!is_number_char(input, j)) {
									break;
								}
							}
						}
						// Check for scientific notation (with or without a
						// decimal part: `-2.5e-3`, `-1e5`)
						if (
							j > status.i + 1 &&
							j < input.length &&
							(input[j] === "e" || input[j] === "E") &&
							j + 1 < input.length &&
							(is_number_char(input, j + 1) ||
								((input[j + 1] === "+" || input[j + 1] === "-") &&
									j + 2 < input.length &&
									is_number_char(input, j + 2)))
						) {
							j++;
							if (input[j] === "+" || input[j] === "-") j++;
							for (; j < input.length; j++) {
								if (!is_number_char(input, j)) {
									break;
								}
							}
						}
					}
					if (j > status.i + 1) {
						value = input.substring(status.i, j);
						status.i = j - 1;
					}
				} else if (
					value === "." &&
					is_number(input[status.i + 1]) &&
					is_number(status.tokens.at(-1)?.value ?? "")
				) {
					// It's a float, add the decimal part to the previous token
					const previous_token = status.tokens.at(-1)!;
					let end = status.i + 2;
					for (let j = status.i + 2; j < input.length; j++) {
						if (!is_number_char(input, j)) {
							end = j;
							break;
						}
						end = j + 1;
					}
					// Check for scientific notation: e/E followed by optional +/- and digits
					if (
						end < input.length &&
						(input[end] === "e" || input[end] === "E") &&
						end + 1 < input.length &&
						(is_number(input[end + 1]) ||
							((input[end + 1] === "+" || input[end + 1] === "-") &&
								end + 2 < input.length &&
								is_number(input[end + 2])))
					) {
						let exp_end = end + 2;
						if (input[end + 1] === "+" || input[end + 1] === "-") {
							exp_end = end + 3;
						}
						for (let j = exp_end; j < input.length; j++) {
							if (!is_number_char(input, j)) {
								break;
							}
							exp_end = j + 1;
						}
						end = exp_end;
					}
					previous_token.value += input.substring(status.i, end);
					status.start = end;
					status.i = end - 1;
					continue;
				} else if (value === "`" && input.substring(status.i, status.i + 3) === "```") {
					// LEGACY fence (retired): ``` bodies became `#raw { … }`.
					// The scan is kept so the stream stays in sync and the
					// parser can point at the replacement; the marker value is
					// distinct so nothing treats it as a real raw block.
					for (let j = status.i + 1; j < input.length; j++) {
						if (input[j] === "`" && input.substring(j, j + 3) === "```") {
							value = input.substring(status.i + 3, j);
							status.i = j + 3;
							break;
						}
					}
					status.tokens.push({ value: "raw_legacy", i: symbol_start });
				}
				const token: Token = { value, i: symbol_start };
				if (status.unterminated) {
					token.unterminated = true;
					status.unterminated = false;
				}
				status.tokens.push(token);
			}
			status.start = status.i + 1;
		}
	}

	// Add the last word
	if (input.length > status.start) {
		const value = input.substring(status.start, input.length);
		if (value.trim() !== "") {
			status.tokens.push({ value, i: status.start });
		}
	}

	return status.tokens;
}

function consume_string(input: string, status: TokenizeStatus) {
	// Escape pairing: a backslash consumes the NEXT char as part of an escape
	// pair (`\\`, `\n`, `\"`, ...). Without this, `\{` was misread as an
	// interpolation start and `\\"` misread as an escaped closing quote —
	// i.e. literal backslashes were hazardous. The pairing is tracked
	// left-to-right: an odd run of N backslashes escapes its successor; the
	// check `input[j + 1] === "{"` is therefore only reached when the
	// backslash at j is itself NOT escaped.
	let skip_next = false;
	// Whether a continuation line (one starting with `"`) has made this a
	// multiline string, whose last line may end without a closing quote. A
	// string that reaches a line break (or EOF) without one never closed.
	let continued = false;
	for (let j = status.i + 1; j < input.length; j++) {
		if (input[j] === "\n") {
			// A backslash immediately before a line break is not an escape
			// here (keeps the historical multiline-continuation scan).
			skip_next = false;
			const next_quote = find_next_line_quote(input, j + 1);
			if (next_quote !== -1) {
				continued = true;
				let next = next_quote + 1;
				while (next < input.length && is_whitespace_char(input, next)) next++;
				j = next - 1;
			} else {
				if (!continued) status.unterminated = true;
				return j;
			}
		} else if (skip_next) {
			// The second half of an escape pair — consumed as a unit.
			skip_next = false;
		} else if (input[j] === "\\" && input[j + 1] === "{") {
			status.tokens.push({ value: input.substring(status.i, j), i: status.i });
			status.i = j;
			status.tokens.push({ value: "\\{", i: status.i });
			let end = consume_interpolated_expression(input, status.i);
			let fragment = input.substring(status.i + 2, end);
			// A format spec (`\{expr:.2}`, `\{x:08x}`) rides after the
			// expression's top-level `:`. Emit it as ONE raw token so the
			// expression tokenizer never sees it (a bare `:` has no meaning in
			// an expression, and `03`/`>8`/`.2` would mis-lex as literals or
			// operators). The suffix must match the spec charset and run to
			// the end of the fragment; anything else stays part of the
			// expression (e.g. a lambda constraint's `:`).
			const spec_at = find_format_spec_split(fragment);
			let spec_token: Token | undefined;
			if (spec_at !== -1) {
				spec_token = { value: fragment.substring(spec_at), i: status.i + 2 + spec_at };
				fragment = fragment.substring(0, spec_at);
			}
			status.i = status.i + 2;
			for (let subtoken of tokenize(fragment)) {
				subtoken.i += status.i;
				status.tokens.push(subtoken);
			}
			if (spec_token) {
				status.tokens.push(spec_token);
			}
			status.i = end;
			status.tokens.push({ value: "}", i: status.i });
			status.i = status.i + 1;
			// Skip past the interpolation so the outer scan doesn't re-walk the
			// expression body (which could contain `"` or `\n` and confuse the
			// surrounding string scan).
			j = end;
		} else if (input[j] === "\\") {
			// Start of an escape pair — its successor is payload, so the
			// next iteration skips it instead of scanning it.
			skip_next = true;
		} else if (input[j] === '"') {
			return j + 1;
		}
	}
	if (!continued) status.unterminated = true;
	// Unterminated at EOF: return one PAST the opening quote at minimum, so
	// the tokenizer's `status.i = end - 1` advance always moves forward. A
	// string whose opening quote sits at (or adjacent to) EOF otherwise
	// returned its own index, and the main loop re-entered here forever —
	// an infinite token run that ended in heap exhaustion.
	return Math.max(input.length - 1, status.i + 1);
}

function find_next_line_quote(input: string, line_start: number): number {
	let k = line_start;
	while (k < input.length && input[k] !== "\n" && is_whitespace_char(input, k)) k++;
	if (k < input.length && input[k] === '"') return k;
	return -1;
}

function consume_interpolated_expression(input: string, i: number) {
	let depth = 0;
	for (let j = i; j < input.length; j++) {
		if (input[j] === "{") {
			depth += 1;
		} else if (input[j] === "}") {
			depth -= 1;
			if (depth === 0) {
				return j;
			}
		}
	}
	return input.length - 1;
}

/** Index of the `:` starting a format spec in an interpolation body, or -1.
 *  The spec (if any) always runs to the end of the fragment, so the
 *  RIGHTMOST top-level `:` wins; colons inside string/char literals and
 *  parentheses/brackets are skipped. The parse layer validates the spec
 *  grammar — a top-level `:` has no other meaning in an expression, so any
 *  one found here is treated as a spec attempt and reported there. */
function find_format_spec_split(fragment: string): number {
	let depth = 0;
	let candidate = -1;
	let in_string = false;
	let in_char = false;
	for (let j = 0; j < fragment.length; j++) {
		const c = fragment[j];
		if (in_string || in_char) {
			if (c === "\\") {
				j += 1;
			} else if (in_string && c === '"') {
				in_string = false;
			} else if (in_char && c === "'") {
				in_char = false;
			}
			continue;
		}
		if (c === '"') {
			in_string = true;
		} else if (c === "'") {
			in_char = true;
		} else if (c === "(" || c === "[") {
			depth += 1;
		} else if (c === ")" || c === "]") {
			depth -= 1;
		} else if (c === ":" && depth === 0) {
			// A `::` namespace separator (`Text::Regex.test(x)`), not a spec.
			if (fragment[j + 1] !== ":" && fragment[j - 1] !== ":") {
				candidate = j;
			}
		}
	}
	return candidate;
}

function consume_comment(input: string, status: TokenizeStatus) {
	for (let j = status.i + 1; j < input.length; j++) {
		if (input[j] === "\n") {
			return j;
		}
	}
	return input.length - 1;
}

function consume_block_comment(input: string, status: TokenizeStatus) {
	let depth = 0;
	let nested_at: number | undefined;
	for (let j = status.i; j < input.length; j++) {
		if (input[j] === "/" && input[j + 1] === "*") {
			if (depth > 0 && nested_at === undefined) nested_at = j;
			depth += 1;
		} else if (input[j] === "*" && input[j + 1] === "/") {
			depth -= 1;
			if (depth === 0) {
				status.block_comments?.push({ start: status.i, end: j + 2, closed: true, nested_at });
				return j + 2;
			}
		}
	}
	status.block_comments?.push({ start: status.i, end: input.length, closed: false, nested_at });
	return input.length - 1;
}

//function is_word(input: string) {
//  for (let i = 0; i < input.length; i++) {
//    if (!is_word_char(input, i)) {
//      return false;
//    }
//  }
//  return true;
//}

function is_word_char(input: string, i: number) {
	let code = input.charCodeAt(i);
	return (
		// 0-9
		(code > 47 && code < 58) ||
		// A-Z
		(code > 64 && code < 91) ||
		// a-z
		(code > 96 && code < 123) ||
		// _
		code === 95
	);
}

function is_number(input: string) {
	let start = 0;
	if (input[0] === "-" || input[0] === "+") start = 1;
	if (start >= input.length) return false;
	// A valid number must start with an actual digit (0-9), not just an
	// underscore — otherwise identifiers like `_0` are mistaken for numbers
	// and `._0` after them is tokenized as a float extension.
	if (input.charCodeAt(start) < 48 || input.charCodeAt(start) > 57) return false;
	for (let i = start; i < input.length; i++) {
		if (!is_number_char(input, i)) {
			return false;
		}
	}
	return true;
}

function is_number_char(input: string, i: number) {
	let code = input.charCodeAt(i);
	return (
		// 0-9
		(code > 47 && code < 58) || code === 95
	);
}

function is_hex_char(input: string, i: number) {
	let code = input.charCodeAt(i);
	return (
		// 0-9
		(code > 47 && code < 58) ||
		// A-F
		(code > 64 && code < 71) ||
		// a-f
		(code > 96 && code < 103) ||
		code === 95
	);
}

function is_octal_char(input: string, i: number) {
	let code = input.charCodeAt(i);
	// 0-7
	return (code > 47 && code < 56) || code === 95;
}

function is_binary_char(input: string, i: number) {
	let code = input.charCodeAt(i);
	// 0-1
	return code === 48 || code === 49 || code === 95;
}

function normalize_multiline_string(value: string): string {
	if (!value.includes("\n")) return value;
	const lines = value.split("\n");
	if (lines.length <= 1) return value;
	let result = lines[0];
	for (let i = 1; i < lines.length; i++) {
		const stripped = lines[i].trimStart();
		if (stripped.startsWith('"')) {
			result += "\n" + stripped.substring(1);
		} else {
			result += "\n" + lines[i];
		}
	}
	if (!result.endsWith('"')) {
		result += '"';
	}
	return result;
}

function is_whitespace(input: string) {
	for (let i = 0; i < input.length; i++) {
		if (!is_whitespace_char(input, i)) {
			return false;
		}
	}
	return true;
}

function is_whitespace_char(input: string, i: number) {
	let code = input.charCodeAt(i);
	return code === 32 || (code >= 9 && code <= 13);
}
