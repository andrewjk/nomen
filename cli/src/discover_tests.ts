import tokenize from "../../src/tokenize.ts";
import type Token from "../../src/types/Token.ts";

// A discovered test function: `pub func <name> = (ref Tester t)`.
export interface TestFunction {
	name: string;
	/** The `#if` condition it is declared under, if any. */
	when?: string;
	/** Set if it calls `t.expect_panic`. */
	panics?: boolean;
}

// A discovered benchmark: `pub func <name> = (ref Tester t)` whose body calls
// `t.bench(label, fn)` (or `t.bench_n(...)`). `fn` is the function the harness
// must time.
export interface BenchFunction {
	name: string;
	// The function reference passed to `t.bench`/`t.bench_n`, e.g. `add_once`.
	target: string;
	// The label passed to `t.bench`, as written when it isn't a plain string.
	label: string;
	// Explicit sample count from `bench_n`, or undefined for the default.
	samples?: number;
	/** The `#if` condition it is declared under, if any. */
	when?: string;
}

/** A `t.expect_error(source, message)` in a test. */
export interface ExpectedError {
	test: string;
	/** The code that shouldn't compile. */
	source: string;
	/** Part of the error's message, or its code. */
	message: string;
	/** The `#if` condition the test is declared under, if any. */
	when?: string;
}

interface FoundTest {
	name: string;
	when?: string;
	/** The name of the Tester parameter. */
	tester: string;
	body: Token[];
}

const IDENTIFIER = /^[A-Za-z_]\w*$/;

/**
 * The test functions in a file's source: every file-scope
 * `pub func <name> = (ref Tester t)`. A function that looks like one but
 * isn't is the checker's to report (src/check/check_test_functions.ts), so
 * the two must agree on what a test is.
 */
export function extract_test_functions(source: string): TestFunction[] {
	return find_tests(source).map(({ name, tester, body, when }) => {
		const test: TestFunction = { name };
		if (when) test.when = when;
		if (body.some((_, i) => read_tester_call(body, i, tester, ["expect_panic"]))) {
			test.panics = true;
		}
		return test;
	});
}

/**
 * Find benchmark functions: test functions whose body calls `t.bench(...)` or
 * `t.bench_n(...)`. Returns the target function (the thing to time) and label.
 */
export function extract_bench_functions(source: string): BenchFunction[] {
	const benches: BenchFunction[] = [];
	for (const { name, tester, body, when } of find_tests(source)) {
		for (let i = 0; i < body.length; i++) {
			const bench = read_bench_call(body, i, tester);
			if (!bench) continue;
			benches.push({ name, ...bench, when });
			break;
		}
	}
	return benches;
}

/** The code that a file's tests expect not to compile, where it is a plain string. */
export function extract_expected_errors(source: string): ExpectedError[] {
	const out: ExpectedError[] = [];
	for (const { name, tester, body, when } of find_tests(source)) {
		for (let i = 0; i < body.length; i++) {
			const args = read_tester_call(body, i, tester, ["expect_error"]);
			const texts = args?.map((arg) => (arg.length === 1 ? plain_string(arg[0]) : undefined));
			if (texts?.[0] === undefined || texts[1] === undefined) continue;
			out.push({ test: name, source: texts[0], message: texts[1], when });
		}
	}
	return out;
}

const ESCAPES: Record<string, string> = { n: "\n", t: "\t", r: "\r" };

/** What a string token holds; undefined if it's something else or has a `\{…}`. */
function plain_string(token: Token): string | undefined {
	const { value } = token;
	if (value.length < 2 || !value.startsWith('"') || !value.endsWith('"')) return undefined;
	if (/(?<!\\)(?:\\\\)*\\\{/.test(value)) return undefined;
	return value.slice(1, -1).replace(/\\(.)/gs, (_, c: string) => ESCAPES[c] ?? c);
}

function find_tests(source: string): FoundTest[] {
	const tokens = fold_strings(tokenize(source), source);
	const found: FoundTest[] = [];
	collect_tests(tokens, 0, tokens.length, [], found);
	return found;
}

/**
 * Collect the tests between `i` and `end`, which are at file scope. The arms of
 * a file-scope `#if`/`#switch` still are: `conditions` is what selects them.
 */
function collect_tests(
	tokens: Token[],
	i: number,
	end: number,
	conditions: string[],
	found: FoundTest[],
): void {
	/** Collect an arm's tests, from its `{`. Returns the index past it. */
	const collect_arm = (at: number, condition: string[]): number => {
		const arm_end = skip_group(tokens, at);
		collect_tests(tokens, at + 1, arm_end - 1, [...conditions, ...condition], found);
		return arm_end;
	};
	const find_brace = (at: number): number => {
		while (at < end && tokens[at].value !== "{") at++;
		return at;
	};
	const read_condition = (from: number, to: number): string =>
		`(${tokens
			.slice(from, to)
			.map((t) => t.value)
			.join(" ")})`;

	while (i < end) {
		const value = tokens[i].value;
		const directive = value === "#" ? tokens[i + 1]?.value : undefined;
		if (directive === "if" || directive === "switch") {
			/** That no earlier arm was selected. */
			const others: string[] = [];
			const collect_case = (from: number): number => {
				const brace = find_brace(from);
				const condition = read_condition(from, brace);
				const next = collect_arm(brace, [...others, condition]);
				others.push(`!${condition}`);
				return next;
			};
			if (directive === "if") {
				i = collect_case(i + 2);
				if (tokens[i]?.value === "else") i = collect_arm(find_brace(i), others);
			} else {
				i = find_brace(i) + 1;
				while (tokens[i]?.value === "case") {
					const catch_all = tokens[i + 1]?.value === "_";
					i = catch_all ? collect_arm(find_brace(i), others) : collect_case(i + 1);
				}
				i++; // }
			}
			continue;
		}
		if (value === "{") {
			i = skip_group(tokens, i);
			continue;
		}
		const test = value === "pub" ? read_test(tokens, i) : undefined;
		if (!test) {
			i++;
			continue;
		}
		const when = conditions.join(" && ") || undefined;
		if (!found.some((t) => t.name === test.name && t.when === when)) {
			found.push({ ...test, when });
		}
		i = test.end;
	}
}

/** Read `pub func NAME = (ref Tester t)` and its body, starting at `pub`. */
function read_test(tokens: Token[], i: number): (FoundTest & { end: number }) | undefined {
	const accept = (value: string): boolean => {
		if (tokens[i]?.value !== value) return false;
		i++;
		return true;
	};
	const accept_name = (): string | undefined => {
		const value = tokens[i]?.value;
		if (value === undefined || !IDENTIFIER.test(value)) return undefined;
		i++;
		return value;
	};

	i++; // pub
	accept("inline");
	if (!accept("func")) return undefined;
	const name = accept_name();
	if (!name || !accept("=") || !accept("(")) return undefined;
	accept("var");
	if (!accept("ref")) return undefined;
	let type = accept_name();
	while (accept("::")) type = accept_name();
	if (type !== "Tester") return undefined;
	const tester = accept_name();
	if (!tester) return undefined;
	if (tokens[i]?.value === "{") i = skip_group(tokens, i); // a field set
	accept(",");
	if (!accept(")")) return undefined;

	const start = i;
	const end = tokens[i]?.value === "{" ? skip_group(tokens, i) : arrow_body_end(tokens, i);
	return { name, tester, body: tokens.slice(start, end), end };
}

/** Read `t.bench(label, target)` or `t.bench_n(label, target, n)` at `i`. */
function read_bench_call(
	tokens: Token[],
	i: number,
	tester: string,
): Omit<BenchFunction, "name"> | undefined {
	const args = read_tester_call(tokens, i, tester, ["bench", "bench_n"]);
	if (!args) return undefined;
	const [label, target, samples] = args;
	if (!label?.length || target?.length !== 1 || !IDENTIFIER.test(target[0].value)) return undefined;
	const text = label.map((t) => t.value).join(" ");
	const count = samples?.length === 1 ? samples[0].value.replaceAll("_", "") : "";
	return {
		label: /^".*"$/s.test(text) ? text.slice(1, -1) : text,
		target: target[0].value,
		samples: /^\d+$/.test(count) ? parseInt(count, 10) : undefined,
	};
}

/** The arguments of a call at `i` to one of `methods` on the tester. */
function read_tester_call(
	tokens: Token[],
	i: number,
	tester: string,
	methods: string[],
): Token[][] | undefined {
	if (
		tokens[i].value !== tester ||
		tokens[i - 1]?.value === "." ||
		tokens[i + 1]?.value !== "." ||
		!methods.includes(tokens[i + 2]?.value) ||
		tokens[i + 3]?.value !== "("
	) {
		return undefined;
	}
	return split_arguments(tokens.slice(i + 4, skip_group(tokens, i + 3) - 1));
}

function split_arguments(tokens: Token[]): Token[][] {
	const args: Token[][] = [[]];
	for (let i = 0; i < tokens.length;) {
		if (tokens[i].value === ",") {
			args.push([]);
			i++;
			continue;
		}
		const end = is_opener(tokens[i]) ? skip_group(tokens, i) : i + 1;
		args.at(-1)!.push(...tokens.slice(i, end));
		i = end;
	}
	return args;
}

function is_opener(token: Token): boolean {
	return token.value === "(" || token.value === "[" || token.value === "{";
}

/** The index past the bracket that closes the one at `i`. */
function skip_group(tokens: Token[], i: number): number {
	let depth = 0;
	for (; i < tokens.length; i++) {
		const value = tokens[i].value;
		if (is_opener(tokens[i])) depth++;
		else if (value === ")" || value === "]" || value === "}") {
			depth--;
			if (depth === 0) return i + 1;
		}
	}
	return i;
}

const DECLARATION_STARTS = new Set(
	"pub internal func inline struct mv enum error bitset checked trait type extend import const var # @ }".split(
		" ",
	),
);

/**
 * Where a `=> expression` body ends. The tokens carry no line breaks, so it
 * is the next thing that can only start a declaration (or close an `#if` arm).
 */
function arrow_body_end(tokens: Token[], i: number): number {
	while (i < tokens.length && !DECLARATION_STARTS.has(tokens[i].value)) {
		i = is_opener(tokens[i]) ? skip_group(tokens, i) : i + 1;
	}
	return i;
}

/**
 * Join each interpolated string's pieces into one token, so that braces and
 * names inside it aren't read as code.
 */
function fold_strings(tokens: Token[], source: string): Token[] {
	const skip_string = (i: number): number => {
		i++;
		while (tokens[i]?.value === "\\{") {
			let depth = 0;
			for (i++; i < tokens.length;) {
				const value = tokens[i].value;
				if (value.startsWith('"')) {
					i = skip_string(i);
					continue;
				}
				i++;
				if (value === "{") depth++;
				else if (value === "}" && depth-- === 0) break;
			}
			i++; // the text up to the next interpolation or the closing quote
		}
		return i;
	};

	const out: Token[] = [];
	for (let i = 0; i < tokens.length;) {
		const token = tokens[i];
		if (!token.value.startsWith('"') || tokens[i + 1]?.value !== "\\{") {
			out.push(token);
			i++;
			continue;
		}
		i = skip_string(i);
		const last = tokens[Math.min(i, tokens.length) - 1];
		out.push({ value: source.slice(token.i, last.i + last.value.length), i: token.i });
	}
	return out;
}
