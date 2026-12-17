import add_error from "../../add_error.ts";
import type Token from "../../types/Token.ts";
import type ParseStatus from "../ParseStatus.ts";

// Spellings carried over from other languages (Rust, JS/TS, Go, C, Kotlin).
// Each gets one error naming the Nomen spelling, and the parser steps over
// the construct so it doesn't cascade into unrelated errors.

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FUNC_KEYWORDS = new Set(["fn", "function", "fun"]);
const CLOSERS: Record<string, string> = { "(": ")", "{": "}", "[": "]" };

function token_at(status: ParseStatus, offset: number): Token | undefined {
	return status.tokens[status.i + offset];
}

function is_name(token: Token | undefined): boolean {
	return !!token && NAME.test(token.value);
}

/** True when the next two tokens are written with no space between them. */
function touching(status: ParseStatus, a: string, b: string): boolean {
	const first = token_at(status, 0);
	const second = token_at(status, 1);
	return first?.value === a && second?.value === b && second.i === first.i + first.value.length;
}

/** Steps over the bracketed group that starts at the current token. */
export function skip_balanced(status: ParseStatus) {
	const open = token_at(status, 0)?.value ?? "";
	const close = CLOSERS[open];
	if (!close) return;
	let depth = 0;
	while (status.i < status.tokens.length) {
		const value = status.tokens[status.i].value;
		status.i++;
		if (value === open) depth++;
		if (value === close && --depth === 0) return;
	}
}

/**
 * `fn add(…) { … }`, `function add(…) { … }`, `fun add(…) { … }`: reports
 * the `func` form and skips the declaration. Only fires when a name and `(`
 * (or `<`) follow, so `fn` stays usable as an ordinary name.
 */
export function foreign_function_keyword(status: ParseStatus): boolean {
	const keyword = token_at(status, 0);
	const name = token_at(status, 1);
	const after = token_at(status, 2)?.value;
	if (!keyword || !FUNC_KEYWORDS.has(keyword.value) || !is_name(name)) return false;
	if (after !== "(" && after !== "<") return false;
	add_error(
		status,
		"fn_is_not_nomen",
		`'${keyword.value}' isn't Nomen — declare a function as 'func ${name!.value} = (int x, out int) { ... }'`,
		keyword.i,
	);
	while (status.i < status.tokens.length) {
		const value = status.tokens[status.i].value;
		if (value === "}") return true;
		if (value === "{") {
			skip_balanced(status);
			return true;
		}
		status.i++;
	}
	return true;
}

/**
 * `let x = …` and `let mut x = …` at the current `let`: Nomen's `let`
 * yields a branch value, so a binding is reported and re-read as the
 * `const` (or `var`) declaration it meant. Returns that keyword, with the
 * parser positioned on it, or undefined when this is an ordinary `let`.
 */
export function foreign_let(status: ParseStatus): "const" | "var" | undefined {
	const let_token = token_at(status, 0)!;
	if (token_at(status, 1)?.value === "mut" && is_name(token_at(status, 2))) {
		if (token_at(status, 3)?.value !== "=") return undefined;
		add_error(
			status,
			"let_mut_is_not_nomen",
			`'let mut' isn't Nomen — declare a binding that changes with 'var'`,
			let_token.i,
		);
		status.i++;
		status.tokens[status.i] = { ...status.tokens[status.i], value: "var" };
		return "var";
	}
	if (is_name(token_at(status, 1)) && token_at(status, 2)?.value === "=") {
		add_error(
			status,
			"let_yields_branch",
			`'let' yields a branch value — declare a binding with 'const' (or 'var' if it changes)`,
			let_token.i,
		);
		status.tokens[status.i] = { ...let_token, value: "const" };
		return "const";
	}
	return undefined;
}

/**
 * The C conditional `cond ? a : b`, at the `?`. Reports the `if` expression
 * and steps over both arms.
 */
export function foreign_ternary(status: ParseStatus, parse_arm: () => void) {
	add_error(
		status,
		"ternary_is_not_nomen",
		`'? :' isn't Nomen — write 'if cond -> a else -> b'`,
		token_at(status, 0)!.i,
	);
	status.i++;
	parse_arm();
	if (token_at(status, 0)?.value === ":") {
		status.i++;
		parse_arm();
	}
}

/** `x++` / `x--` at the first `+` / `-`. Returns the compound operator to use. */
export function foreign_increment(status: ParseStatus): "+=" | "-=" | undefined {
	const op = token_at(status, 0)?.value;
	if ((op !== "+" && op !== "-") || !touching(status, op, op)) return undefined;
	add_error(
		status,
		"increment_is_not_nomen",
		`'${op}${op}' isn't Nomen — write 'x ${op}= 1'`,
		token_at(status, 0)!.i,
	);
	status.i += 2;
	return op === "+" ? "+=" : "-=";
}

/** Go's `x := …` at the `:`. Returns true when it was reported. */
export function foreign_short_declaration(status: ParseStatus): boolean {
	if (!touching(status, ":", "=")) return false;
	add_error(
		status,
		"colon_equals_is_not_nomen",
		`':=' isn't Nomen — declare with 'const x = …' (or 'var' if it changes)`,
		token_at(status, 0)!.i,
	);
	status.i += 2;
	return true;
}

/** `for (init; cond; step) { … }` at the `(` after `for`. */
export function foreign_c_for(status: ParseStatus): boolean {
	if (token_at(status, 0)?.value !== "(") return false;
	add_error(
		status,
		"c_style_for_is_not_nomen",
		`C-style 'for (…; …; …)' isn't Nomen — write 'for i of 0..n' (or a 'while' loop)`,
		token_at(status, 0)!.i,
	);
	skip_balanced(status);
	if (token_at(status, 0)?.value === "{") skip_balanced(status);
	return true;
}
