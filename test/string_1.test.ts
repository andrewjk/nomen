import path from "node:path";

import { describe, test, expect } from "vite-plus/test";

import build, { build_needs_objc, default_platform } from "../src/build";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import check_output from "./check_output";
import { output_batch } from "./output_batch";
import parse_with_imports, { parse_raw, parse_program } from "./parse_with_imports";
import { load_system_fn_names, load_system_struct_names, require_system_lib } from "./system_lib";

describe("string_accumulators", () => {
	const batch = output_batch("string_accumulators");

	// PERF_PLAN item 8: the Regex/String O(n²) accumulator shapes, pinned at the
	// runtime level — results AND tracked lengths (the aarch64 fixed-array
	// to_string bodies returned a garbage length half before the rewrite).

	describe("accumulator shapes", () => {
		batch.test(
			"Regex.match returns the full first span",
			`
var string m = Regex.match("[a-z]+", "1234567890 thematchedspankeepsgoing more")
Console.write(m + "\\n")
Console.write(m.length.to_string() + "\\n")
Console.write("'" + Regex.match("q", "abc") + "' " + Regex.match("q", "abc").length.to_string() + "\\n")
`,
			"regex_match_span",
			"thematchedspankeepsgoing\n24\n'' 0\n",
		);

		batch.test(
			"Regex.replace_all runs (prefilter on, off, and empty matches)",
			`
Console.write(Regex.replace_all("<[^>]*>", "keep<drop>keep<also drop>end", "|") + "\\n")
Console.write(Regex.replace_all("[^z]x", "no matches in here", "Q") + "E\\n")
Console.write(Regex.replace_all("x*", "abc", "-") + "\\n")
Console.write(Regex.replace_all("(>[^\\n]+)?\\n", ">head one\\nseq1\\n>head two\\nseq2\\n", "") + "|\\n")
Console.write(Regex.replace_all("a", "banana", "X") + "\\n")
`,
			"regex_replace_all_runs",
			"keep|keep|end\nno matches in hereE\n-a-b-c\nseq1seq2|\nbXnXnX\n",
		);

		batch.test(
			"String.replace_all lengths and growth",
			`
var string r = "mississippi".replace_all("ss", "SS")
Console.write(r + "\\n")
Console.write(r.length.to_string() + "\\n")
Console.write("hi".replace_all("i", "iii").length.to_string() + "\\n")
Console.write("abc".replace_all("z", "long").length.to_string() + "\\n")
`,
			"string_replace_all_lengths",
			"miSSiSSippi\n11\n4\n3\n",
		);

		batch.test(
			"fixed-array to_string: content and tracked length",
			`
const arr = Array(1, 2, 3)
var string s = arr.to_string()
Console.write(s + "\\n")
Console.write(s.length.to_string() + "\\n")
var acc = 0
var i = 0
while i < 100; i += 1 {
	acc += arr.to_string().length
}
Console.write(acc.to_string() + "\\n")
const chars = Array('a', 'b', 'c')
var string cs = chars.to_string()
Console.write(cs + " " + cs.length.to_string() + "\\n")
`,
			"array_to_string_lengths",
			"123\n3\n300\nabc 3\n",
		);
	});
});

describe("string_assign_value_semantics", () => {
	const system = get_library(path.resolve(import.meta.dirname, "../core"));

	/** Parse + check a FULL program and build it for one arch. Returns the code
	 *  of main's section only (library code shares the file). */
	function build_main(input: string, arch: "aarch64" | "c"): string {
		const parsed = parse(input, system, undefined, { arch });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch, audit: false });
		expect(result.errors ?? []).toEqual([]);
		if (arch === "c") {
			const start = result.code.indexOf("int main()");
			// The section ends at the next function comment — or at the first
			// memory-foreign adapter (core unsafe bodies emit foreign_free/malloc
			// calls and their adapters, which would otherwise pollute counts).
			let end = result.code.indexOf("// Func", start + 8);
			for (const marker of [
				"nomen_string foreign_",
				"void foreign_",
				"unsigned long long foreign_",
			]) {
				const m = result.code.indexOf(marker, start + 8);
				if (m !== -1 && (end === -1 || m < end)) end = m;
			}
			return result.code.slice(start, end === -1 ? undefined : end);
		}
		const lines = result.code.split("\n");
		const start = lines.findIndex((l) => l === "_main:");
		let end = lines.length;
		for (let i = start + 1; i < lines.length; i++) {
			if (/^[A-Za-z_][A-Za-z0-9_]*:$/.test(lines[i])) {
				end = i;
				break;
			}
		}
		return lines.slice(start, end).join("\n");
	}

	/** Compile + run a full program on BOTH backends and pin its stdout. */
	async function run_program(input: string, name: string, expected: string) {
		// Per-target parses: the `#if META.arch` fold selects raw arms at check
		// time (stage 5), so each backend's build needs its own checked tree.
		const parsed_a64 = parse(input, system, undefined, { arch: "aarch64" });
		expect(parsed_a64.errors).toEqual([]);
		const parsed_c = parse(input, system, undefined, { arch: "c" });
		expect(parsed_c.errors).toEqual([]);
		// A STALE system object (library edit the prebuild worker never rebuilt)
		// is treated like a MISSING one: single TU — pairing a stale system.o
		// with a fresh user TU is the struct-layout-crash hazard.
		const split_available = (arch: "aarch64" | "c") =>
			!build_needs_objc(parsed_a64.root, default_platform()) && require_system_lib(arch, true);
		for (const arch of ["aarch64", "c"] as const) {
			const options = { arch, audit: true };
			const root = arch === "aarch64" ? parsed_a64.root : parsed_c.root;
			const split = split_available(arch);
			const result = split
				? build(root, {
						...options,
						emit_mode: "user",
						system_struct_names: load_system_struct_names(),
					})
				: build(root, options);
			await check_output(name, result, expected, {
				...options,
				system_lib: split,
				system_fn_names: load_system_fn_names(),
			});
		}
	}

	function count(code: string, needle: string): number {
		return code.split(needle).length - 1;
	}

	/**
	 * String assignment/mv semantics under D3 (string is OWNING): a bare
	 * `s = t` from another string binding is a compile error. An independent
	 * copy is spelled `s = t.copy()` (a real heap copy, freed like any owned
	 * string); a transfer is spelled `s = mv t` (the source is invalidated and
	 * the pair moves). A string LITERAL initializer stays a fresh heap value.
	 * These pins keep the original memory-soundness intent: independent copies
	 * must not alias, transfers must free exactly once, and a variable that
	 * receives a borrow and later a heap value must own heap on every path
	 * (now spelled `.copy()` at the borrow reception — the retired silent
	 * strdup-at-restart is gone).
	 */

	test("cross-scope assign then plain read prints the copied value", async () => {
		const input = `
import System

pub func main = () {
	var string s = "init"
	if true {
		var string t = 42.to_string()
		s = t.copy()
	}
	Console.write(s)
}
`;
		await run_program(input, "string_assign_cross_scope_read", "42");
	});

	test("no-initializer assignee: assign out of an inner scope, read after", async () => {
		// The eager displaced-value free must see a zeroed pair (C emits
		// `= {0, 0}` for no-init string locals), and the copied value must
		// survive the source's scope exit.
		const input = `
import System

pub func main = () {
	var string s
	if true {
		var string t = 42.to_string()
		s = t.copy()
	}
	Console.write(s)
}
`;
		await run_program(input, "string_assign_noinit_target", "42");
	});

	test("assign then return of the assignee hands the caller its own copy", async () => {
		const input = `
import System

func f = (out string) {
	var string t = 42.to_string()
	var string s = "init"
	s = t.copy()
	return s
}

pub func main = () {
	Console.write(f())
}
`;
		await run_program(input, "string_assign_return_escape", "42");
	});

	test("ref mutation after the assign stays isolated to the assignee", async () => {
		const input = `
import System

pub func main = () {
	var string t = 42.to_string()
	var string s = "init"
	s = t.copy()
	var int i = 0
	while i < s.length; i += 1 {
		s.set(i, 'X')
	}
	Console.write(s)
	Console.write(t)
}
`;
		await run_program(input, "string_assign_mutation_isolated", "XX42");
	});

	test("same-scope assign reads both names and frees exactly once", async () => {
		const input = `
import System

pub func main = () {
	var string t = 42.to_string()
	var string s = "init"
	s = t.copy()
	Console.write(s)
	Console.write(t)
}
`;
		await run_program(input, "string_assign_same_scope_reads", "4242");
	});

	test("loop accumulator keeps working (explicit mv)", async () => {
		// The accumulator is heap-initialized (`"".to_string()`) so the in-loop
		// reassign's displaced-value free is emitted on both backends; the loop
		// then transfers each iteration's fresh string with `mv part`.
		const input = `
import System

pub func main = () {
	var string acc = "".to_string()
	var int i = 0
	while i < 3; i += 1 {
		var string part = i.to_string()
		acc = mv part
		i += 1
	}
	Console.write(acc)
}
`;
		await run_program(input, "string_assign_loop_accumulator", "2");
	});

	test("explicit mv transfers (no strdup, single free)", async () => {
		const input = `
import System

pub func main = () {
	var t = "aaaa".to_string()
	var string s = "init"
	s = mv t
	Console.write(s)
}
`;
		await run_program(input, "string_assign_move_last_use", "aaaa");

		// `s`'s literal initializer is heap-forced (the target of a value assign
		// owns heap), so its throwaway literal copy is eager-freed at the
		// reassign, and the transferred pair is freed once at exit — through s.
		// t's own free stays in the body but is FLAG-GUARDED
		// (`if (!_mv_owns_t)`): the transfer set the flag, so the guard skips at
		// runtime; keeping the free alive preserves the not-taken path's reclaim
		// when the transfer is conditional (the loop-local leak fix). Three frees.
		const c = build_main(input, "c");
		expect(c).toContain("s = t;");
		expect(c).not.toContain("nomen_str_dup(t)");
		expect(c).toContain("if (!_mv_owns_t) { nomen_free(t.ptr); }");
		expect(count(c, "free(")).toBe(3);

		const a64 = build_main(input, "aarch64");
		expect(count(a64, "bl string_to_string")).toBe(1);
		// The transfer copies the pair with no allocator call; s's literal init
		// copy is strdup'd (the transfer makes s a heap receptacle), and the
		// frees are the displaced literal at the reassign, t's flag-guarded
		// donor free (skipped at runtime), and the transferred block at exit.
		expect(count(a64, "// str_copy")).toBe(1);
		expect(count(a64, "bl _nomen_free")).toBe(3);
	});

	test("read-after demands an explicit copy (both names get a copy)", async () => {
		const input = `
import System

pub func main = () {
	var t = "aaaa".to_string()
	var string s = "init"
	s = t.copy()
	Console.write(s)
	Console.write(t)
}
`;
		await run_program(input, "string_assign_move_refused_read", "aaaa");

		const c = build_main(input, "c");
		// D3: the independent copy is a spelled `.copy()` (a heap deep copy).
		expect(c).toContain("string_copy(t)");
		// s's forced literal copy (eager-freed at the reassign), t's own copy,
		// and s's copied value at exit.
		expect(count(c, "free(")).toBe(3);
	});

	/**
	 * Borrow-INITIALIZED assignees under D3: receiving a string borrow into an
	 * mv local is spelled `src.at(0).copy()` — an owned heap copy — and a
	 * later heap value is spelled `b = mv t`. The target owns heap on every
	 * path (the copy is always heap), so the unconditionally emitted reassign
	 * and scope-exit frees are valid even when the reassign branch never
	 * executes. The retired silent strdup-at-restart is gone.
	 */

	test("borrow-initialized assignee: heap reassign in a branch, read after", async () => {
		const input = `
import System

pub func main = () {
	var string[] src = ["hello"]
	var string b = src.at(0).copy()
	if true {
		var string t = 42.to_string()
		b = mv t
	}
	Console.write(b)
}
`;
		await run_program(input, "string_assign_borrow_init_assignee", "42");
	});

	test("borrow-reception assignee: heap reassign in a branch, reads around", async () => {
		const input = `
import System

pub func main = () {
	var string[] src = ["hello"]
	var string b
	b = src.at(0).copy()
	Console.write(b)
	if true {
		var string t = 42.to_string()
		b = mv t
	}
	Console.write(b)
}
`;
		await run_program(input, "string_assign_borrow_receptacle", "hello42");
	});

	test("borrow-reception assignee: restart inside a loop frees each copy", async () => {
		const input = `
import System

pub func main = () {
	var string[] src = ["hello"]
	var string b
	b = src.at(0).copy()
	var int i = 0
	while i < 3; i += 1 {
		var string t = i.to_string()
		b = mv t
		Console.write(b)
	}
	Console.write(b)
}
`;
		await run_program(input, "string_assign_borrow_receptacle_loop", "0122");
	});

	test("UNTAKEN restart branch leaves the copy alive (no invalid free)", async () => {
		const input = `
import System

pub func main = () {
	var string[] src = ["hello"]
	var string b
	b = src.at(0).copy()
	if 1 < 0 {
		var string t = 42.to_string()
		b = mv t
	}
	Console.write(b)
}
`;
		await run_program(input, "string_assign_borrow_restart_untaken", "hello");
	});

	test("UNTAKEN restart branch, borrow-init declare assignee", async () => {
		const input = `
import System

pub func main = () {
	var string[] src = ["hello"]
	var string b = src.at(0).copy()
	if 1 < 0 {
		var string t = 42.to_string()
		b = mv t
	}
	Console.write(b)
}
`;
		await run_program(input, "string_assign_borrow_init_untaken", "hello");
	});

	test("plain borrow read stays a raw borrow (no forced strdup leak)", async () => {
		const input = `
import System

pub func main = () {
	var string[] src = ["hello"]
	var string b = src.at(0)
	Console.write(b)
}
`;
		await run_program(input, "string_assign_plain_borrow_read", "hello");
		const c = build_main(input, "c");
		expect(c).toContain("b = (src[0L]);");
		expect(c).not.toContain("nomen_str_dup(src[0L]");
	});

	/**
	 * Explicit `s = mv t` keeps its transfer path — and it must actually
	 * TRANSFER: the source's scope-exit free is suppressed and the assignee
	 * frees the bytes once. The pre-fix lowering freed BOTH (C) or left the
	 * assignee dangling (aarch64).
	 */

	/**
	 * D3: a mv string initialized from another binding must be spelled —
	 * `mv u = t` transfers, then `s = mv u` transfers again. The
	 * declaration-keyword mv lowers to a pair assignment with the donor's free
	 * statically spliced (`mv u = t` is unconditional); the ASSIGNMENT mv keeps
	 * the donor's free in the body under its runtime owns-flag — the flag is
	 * set on the transfer path, so the guard skips there and the bytes are
	 * freed exactly once, through s.
	 */

	test("explicit-mv initializer source transfers", () => {
		const input = `
import System

pub func main = () {
	var t = "aaaa".to_string()
	mv u = t
	var string s = "init"
	s = mv u
	Console.write(s)
}
`;
		const c = build_main(input, "c");
		expect(c).toContain("s = u;");
		expect(c).not.toContain("nomen_str_dup(u)");
		// s's heap-forced literal init copy (eager-freed at the reassign), u's
		// flag-guarded donor free (skipped at runtime), and the final copy at
		// scope exit.
		expect(count(c, "free(")).toBe(3);
		expect(c).toContain("if (!_mv_owns_u) { nomen_free(u.ptr); }");

		const a64 = build_main(input, "aarch64");
		expect(count(a64, "// str_copy")).toBe(2);
	});
});

describe("string_builder_numeric", () => {
	const batch = output_batch("string_builder_numeric");

	// PERF_PLAN item 10 — numeric appends + single-pass interpolation.
	//
	// `StringBuilder.append` is an overload set (int / float / char / view
	// string): numeric appends format straight into the buffer (no intermediate
	// string, no snprintf for ints), and the `_string_interpolate_N` helper is a
	// single exact-size copy pass (no snprintf, no sizing scan) whose length is
	// known from the fat-string arguments alone.

	function build_aarch64(input: string): string {
		const parsed = parse_raw(`import System\n${input}`, { arch: "aarch64" });
		expect(parsed.errors).toEqual([]);
		const result = build(parsed.root, { arch: "aarch64" });
		expect(result.errors ?? []).toEqual([]);
		return result.code ?? "";
	}

	describe("StringBuilder numeric appends", () => {
		batch.test(
			"append overloads: int, negative, char, float, string",
			`
var StringBuilder sb = StringBuilder()
sb.append(0)
sb.append("|")
sb.append(42)
sb.append("|")
sb.append(-9001)
sb.append("|")
sb.append('z')
sb.append("|")
sb.append(1.5)
sb.append("|")
sb.append("tail")
Console.write(sb.to_string())`,
			"sb_append_overloads",
			"0|42|-9001|z|1.5|tail",
		);

		batch.test(
			"append matches to_string text for the int extremes",
			`
var StringBuilder sb = StringBuilder()
sb.append(9223372036854775807)
sb.append("|")
sb.append(-9223372036854775808)
sb.append("|")
sb.append(-1)
Console.write(sb.to_string())`,
			"sb_append_int_extremes",
			"9223372036854775807|-9223372036854775808|-1",
		);

		// The aarch64 kernel builds the digits in three registers (1-8, 9-16,
		// 17-20) and lays them down with 8-byte stores: every digit count, both
		// signs, and a buffer that has to grow mid-way.
		{
			const values: bigint[] = [0n];
			let p = 1n;
			for (let d = 1; d <= 18; d++) {
				values.push(p, p * 10n - 1n, -p, -(p * 10n - 1n));
				p *= 10n;
			}
			// 19 digits: 10^18 up to the int64 extremes.
			values.push(p, -p, 9223372036854775807n, -9223372036854775807n);
			const lines = values.map((v) => `sb.append_int(${v})\nsb.append_char(' ')`).join("\n");
			batch.test(
				"append_int renders every digit count",
				`
var sb = StringBuilder()
${lines}
sb.append_int(-9223372036854775807 - 1)
Console.write(sb.to_string())`,
				"sb_append_int_digit_counts",
				`${values.map((v) => v.toString()).join(" ")} -9223372036854775808`,
			);
		}

		batch.test(
			"direct append_int / append_float primitives agree with append",
			`
var StringBuilder a = StringBuilder()
a.append_int(12345)
a.append_float(-2.25)
var StringBuilder b = StringBuilder()
b.append(12345)
b.append(-2.25)
Console.write("\\{a.to_string() == b.to_string()}")`,
			"sb_append_primitives",
			"true",
		);
	});

	describe("single-pass interpolation", () => {
		batch.test(
			"mixed numeric and string arguments",
			`
var string s = "abc"
var int n = -123
Console.write("\\{s}:\\{n}:\\{s.length}:\\{1.25}")`,
			"interp_mixed",
			"abc:-123:3:1.25",
		);

		batch.test(
			"high arity (stack-passed argument pairs)",
			`
Console.write("\\{1}-\\{2}-\\{3}-\\{4}-\\{5}-\\{6}-\\{7}-\\{8}-\\{9}-\\{10}")`,
			"interp_high_arity",
			"1-2-3-4-5-6-7-8-9-10",
		);

		// The old snprintf-based helper consumed '%' as a format directive
		// (`"100%"` lost the sign, and `"%d"` read a garbage argument).
		batch.test(
			"a literal '%' in the source text is copied verbatim",
			`
Console.write("100% of \\{21 + 21}")`,
			"interp_literal_percent",
			"100% of 42",
		);

		batch.test(
			"empty rendered arguments",
			`
var string empty = ""
Console.write("[\\{empty}]\\{""}")`,
			"interp_empty_args",
			"[]",
		);
	});

	describe("single-pass lowering shape (aarch64)", () => {
		function function_asm(code: string, label: string): string {
			const start = code.indexOf(`\n${label}\n`);
			expect(start, `label ${label} not found`).toBeGreaterThanOrEqual(0);
			const body = code.slice(start + 1);
			const end = body.indexOf("\n.p2align");
			return end === -1 ? body : body.slice(0, end);
		}

		test("int.to_string and the interpolation helper avoid snprintf", () => {
			const code = build_aarch64(
				`
func show = (int n, out string) {
	return "\\{n}"
}
show(1)`,
			);
			// The int formatter is a hand-rolled digit loop; the interpolation
			// helper copies fat-string bytes. Neither may call snprintf.
			const int_to_string = function_asm(code, "int_to_string:");
			expect(int_to_string).not.toContain("bl _snprintf");
			const interp = function_asm(code, "_string_interpolate_1:");
			expect(interp).not.toContain("bl _snprintf");
			expect(interp).toContain("bl _nomen_string_malloc");
		});

		test("append_int splices without a call to the primitive", () => {
			const code = build_aarch64(
				`
var StringBuilder sb = StringBuilder()
sb.append_int(7)`,
			);
			// The raw body splices (labels renamed per site), so there is no
			// standalone `StringBuilder_append_int` call, and the append's own
			// body does not call snprintf (the library-wide float formatter
			// legitimately does).
			expect(code).not.toContain("bl StringBuilder_append_int");
			const start = code.indexOf("StringBuilder_append__int:");
			const rest = code.slice(start);
			const body = rest.slice(0, rest.indexOf("\n.p2align"));
			expect(body).not.toContain("bl _snprintf");
			// Division by 10 is a multiply by the reciprocal, not a `udiv`.
			expect(body).toMatch(/umulh x14, x10, x13/);
			expect(body).not.toMatch(/\budiv\b/);
		});
	});

	describe("string_builder_readback", () => {
		// StringBuilder read-back/trim operations (`length`, `ends_with`,
		// `truncate`, `chomp`, `take_since`) — the O(1)-amortized output-writer
		// surface: an incremental renderer can append freely, then read back,
		// measure a section, chomp a trailing separator, or rewind to a mark
		// instead of paying quadratic `string +` accumulation.

		describe("StringBuilder read-back and trim", () => {
			batch.test(
				"length, ends_with, chomp, truncate",
				`
var StringBuilder sb = StringBuilder()
sb.seed("<p>hello</p>\\n")
Console.write_line(sb.length().to_string())
if sb.ends_with("</p>\\n") {
	Console.write_line("ew:yes")
} else {
	Console.write_line("ew:no")
}
if sb.ends_with("nope") {
	Console.write_line("ew2:yes")
} else {
	Console.write_line("ew2:no")
}
sb.chomp()
Console.write_line(sb.length().to_string())
sb.truncate(3)
Console.write_line(sb.to_string())
sb.truncate(99)
Console.write_line(sb.length().to_string())
Console.write_line("done")
`,
				"string_builder_readback_trim",
				"13\new:yes\new2:no\n12\n<p>\n0\ndone\n",
			);

			batch.test(
				"take_since extracts a section and rewinds the mark",
				`
var StringBuilder sb = StringBuilder()
sb.seed("abcXYZ")
var string mid = sb.take_since(3)
Console.write_line(mid)
Console.write_line(sb.to_string())
Console.write_line(sb.length().to_string())
Console.write_line("done")
`,
				"string_builder_take_since",
				"XYZ\nabc\n0\ndone\n",
			);

			// to_string transfers the buffer; before the fix len/cap stayed stale,
			// so a later append skipped the grow (stale cap) and memcpy'd into the
			// null buffer (SIGSEGV). Reuse must yield a valid empty builder.
			batch.test(
				"to_string resets the builder for reuse",
				`
var sb = StringBuilder()
sb.append_string_view("hello")
var string first = sb.to_string()
Console.write_line("first: " + first)
sb.append_string_view("world")
var string second = sb.to_string()
Console.write_line("second: " + second)
Console.write_line(sb.length().to_string())
sb.append_char('!')
Console.write_line("[" + sb.to_string() + "]")
`,
				"string_builder_reuse_after_to_string",
				"first: hello\nsecond: world\n0\n[!]\n",
			);
		});
	});

	describe("string_builder_view", () => {
		describe("StringBuilder view appending and seeding", () => {
			batch.test(
				"append_string_view takes slices without copies",
				`
var string src = "hello world"
var sb = StringBuilder()
sb.append_string_view(src.slice(2, 7))
Console.write("[" + sb.to_string() + "]\\n")
var sb2 = StringBuilder()
sb2.append_string_view(src.slice(0, 5))
sb2.append_string_view(src.slice(5, 11))
Console.write("[" + sb2.to_string() + "]\\n")
var sb3 = StringBuilder()
sb3.append_string_view(src.slice(3, 3))
Console.write("[" + sb3.to_string() + "]\\n")
`,
				"string_builder_append_view",
				"[llo w]\n[hello world]\n[]\n",
			);

			batch.test(
				"seed replaces the buffer with a slice copy",
				`
var string src = "hello world"
var sb = StringBuilder()
sb.seed(src.slice(0, 5))
Console.write("[" + sb.to_string() + "]\\n")
var sb2 = StringBuilder()
sb2.append_char('x')
sb2.seed(src.slice(5, 10))
Console.write("[" + sb2.to_string() + "]\\n")
var sb3 = StringBuilder()
sb3.seed(src.slice(0, 5))
sb3.append_string_view(src.slice(5, 11))
Console.write("[" + sb3.to_string() + "]\\n")
var sb4 = StringBuilder()
sb4.seed(src.slice(4, 4))
Console.write("[" + sb4.to_string() + "]\\n")
`,
				"string_builder_seed",
				"[hello]\n[ worl]\n[hello world]\n[]\n",
			);

			batch.test(
				"seeded builder is independent of its source",
				`
var string src = "abc"
var sb = StringBuilder()
sb.seed(src.slice(0, 3))
src.set(0, 'X')
Console.write("[" + sb.to_string() + "]\\n")
`,
				"string_builder_seed_owned",
				"[abc]\n",
			);
		});
	});

	describe("string_builder_visibility", () => {
		const system = get_library(path.resolve(import.meta.dirname, "../core"));

		// StringBuilder member visibility. Struct members DEFAULT to `pub`, which
		// once made `ensure`/`append_string` (implementation details) callable from
		// user modules and left `to_string`/`take_since` pub only by accident of
		// the default. The surface is now explicit: `to_string`/`take_since` are
		// `pub` (the read-back contract), `ensure`/`append_string` are `internal`
		// (the library's Json/Regex sit on the trusted side of the boundary; user
		// code appends with `append_char`/`append_string_view`).
		// Parsed WITHOUT allow_internal: these checks are about the untrusted
		// user-module side of the System library boundary.

		function check_user_program(source: string) {
			const parsed = parse(source, system, undefined, {});
			return parsed.errors;
		}

		describe("StringBuilder member visibility", () => {
			test("internal append_string is rejected for user modules", () => {
				const errors = check_user_program(`
import System

pub func main = () {
	var StringBuilder sb = StringBuilder()
	sb.append_string("hello")
	Console.write_line(sb.to_string())
}
`);
				expect(errors.map((e) => e.message)).toContain(
					"Can't access internal function: append_string",
				);
			});

			test("internal ensure is rejected for user modules", () => {
				const errors = check_user_program(`
import System

pub func main = () {
	var StringBuilder sb = StringBuilder()
	sb.ensure(64)
}
`);
				expect(errors.map((e) => e.message)).toContain("Can't access internal function: ensure");
			});

			test("pub read-backs still work from user modules", () => {
				const errors = check_user_program(`
import System

pub func main = () {
	var StringBuilder sb = StringBuilder()
	sb.seed("hello")
	Console.write_line(sb.to_string())
	var string tail = sb.take_since(3)
	Console.write_line(tail)
}
`);
				expect(errors).toEqual([]);
			});
		});
	});
});

describe("string_bytes", () => {
	const batch = output_batch("string_bytes");

	describe("string literal byte hazards", () => {
		// Regression: the aarch64 const-fold joined raw literal text, so
		// "a\\x80" + "b" folded to "a\\x80b" and reassembled as 0x0B.
		batch.test(
			"concat with hex escape before hex digit keeps bytes",
			`
const s = "a\\x80" + "b"
Console.write("\\{s.length} ")
var int i = 0
while i < s.length {
	Console.write("\\{s.at(i) as int} ")
	i = i + 1
}
Console.write("\\n")
`,
			"fold_escape_boundary",
			"3 97 128 98 \n",
		);

		batch.test(
			"plain concat still folds",
			`
const s = "ab" + "cd"
const r = "ab" * 3
Console.write("\\{s} \\{r}\\n")
`,
			"fold_plain_concat",
			"abcd ababab\n",
		);

		batch.test(
			"repeat with escapes goes through runtime concat",
			`
const r = "\\x41" * 2
Console.write("\\{r} \\{r.length}\\n")
`,
			"fold_escape_repeat",
			"AA 2\n",
		);

		// Regression: string_literal_length counted every raw char as one
		// byte, so "café".length was 4 instead of 5.
		batch.test(
			"raw multibyte chars count UTF-8 bytes",
			`
const s = "caf\u00e9"
Console.write("\\{s.length} \\{Utf8.char_count(s)}\\n")
`,
			"raw_multibyte_length",
			"5 4\n",
		);

		// Regression: "\\0123" measured 4 (pair + 3 chars) while both
		// backends store LF + "3" (2 bytes).
		batch.test(
			"octal escapes count one byte",
			`
const s = "\\0123"
Console.write("\\{s.length} ")
Console.write("\\{s.at_or_panic(0) as int} \\{s.at_or_panic(1) as int}\\n")
`,
			"octal_escape_length",
			"2 10 51\n",
		);

		// Regression: the C raw-string adapter synthesized length via
		// strlen, truncating at the first NUL.
		batch.test(
			"StringBuilder preserves embedded NUL on all backends",
			`
var sb = StringBuilder()
sb.append_char((0x41 as char))
sb.append_char((0x0 as char))
sb.append_char((0x42 as char))
const s = sb.to_string()
Console.write("\\{s.length} ")
Console.write("\\{s.at_or_panic(0) as int} \\{s.at_or_panic(1) as int} \\{s.at_or_panic(2) as int}\\n")
var sb2 = StringBuilder()
sb2.append_string(s)
const t = sb2.to_string()
Console.write("\\{t.length} \\{t.at_or_panic(1) as int}\\n")
`,
			"builder_embedded_nul",
			"3 65 0 66\n3 0\n",
		);

		// Regression (the allmark 2125-entry entity table): source escapes
		// were spliced into C verbatim, and clang consumes \x greedily —
		// "\x01AMP" decoded \x01A as ONE byte 0x1A (longer runs rejected
		// with "hex escape sequence out of range"). Hex escapes now re-encode
		// as 3-digit octal, which is self-terminating in clang and GAS.
		batch.test(
			"hex escape before hex-digit text keeps its byte",
			`
const s = "\\x01AMP"
Console.write("\\{s.length} ")
var int i = 0
while i < s.length {
	Console.write("\\{s.at(i) as int} ")
	i = i + 1
}
Console.write("\\n")
`,
			"hex_escape_before_text",
			"4 1 65 77 80 \n",
		);

		// "\x012": the octal re-encode must NOT let the trailing 2 glue on
		// (octal caps at 3 digits), so the bytes are 0x01 then '2'.
		batch.test(
			"hex escape stays one byte before an octal digit",
			`
const s = "\\x012"
Console.write("\\{s.length} \\{s.at(0) as int} \\{s.at(1) as int}\\n")
`,
			"hex_escape_octal_digit_boundary",
			"2 1 50\n",
		);

		// "\x123" is byte 0x12 then '3' — the third hex digit is NOT part of
		// the escape (clang/GAS would greedily consume it; the emitters'
		// octal re-encode makes the 2-digit cap real on both backends).
		batch.test(
			"hex runs cap at two digits; the rest is text",
			`
const s = "\\x123"
Console.write("\\{s.length} \\{s.at(0) as int} \\{s.at(1) as int}\\n")
`,
			"hex_escape_two_digit_cap",
			"2 18 51\n",
		);

		// Regression: the aarch64 backend rewrote the `self` keyword via a
		// SUBSTRING replace, so any literal merely containing "self"
		// decoded with a doubled underscore. Only the bare keyword rewrites.
		batch.test(
			"literals containing self are not rewritten",
			`
const s = "myself"
Console.write("\\{s} ")
Console.write("\\{s == "myself"} ")
const t = "a" + "selfish"
Console.write("\\{t} \\{t.length}\\n")
`,
			"self_substring_literal",
			"myself true aselfish 8\n",
		);
	});

	describe("degenerate escape rejections", () => {
		test("unknown and out-of-range escapes are check-time errors", () => {
			const expect_errors = (source: string, messages: string[]) => {
				const parsed = parse_with_imports(source);
				expect(parsed.errors.map((e) => e.message)).toEqual(messages);
			};
			expect_errors(`Console.write("\\8")`, ["unknown escape sequence '\\8'"]);
			expect_errors(`Console.write("\\9tail")`, ["unknown escape sequence '\\9'"]);
			expect_errors(`Console.write("\\x")`, [
				"incomplete hex escape '\\x' — expected 1 or 2 hex digits",
			]);
			expect_errors(`Console.write("\\777")`, ["octal escape '\\777' does not fit in one byte"]);
			expect_errors(`Console.write("\\u00e9")`, [
				"unsupported escape '\\u' — universal character names are not supported",
			]);
		});
	});
});

describe("string_concat", () => {
	const batch = output_batch("string_concat");

	// Runtime string concatenation. Literal + literal is constant-folded, but
	// concatenation involving variables or function results must run at runtime.

	describe("string concat runtime", () => {
		batch.test(
			"concat variable with literal",
			`
var string s = "hello"
var string r = s + " world"
Console.write(r)
`,
			"concat_var_literal",
			"hello world",
		);

		batch.test(
			"concat two function results",
			`
func nt = (int code, out string) {
	if code == 0 { return "A" }
	if code == 1 { return "C" }
	if code == 2 { return "T" }
	return "G"
}

var string r = nt(0) + nt(1)
Console.write(r)
`,
			"concat_two_calls",
			"AC",
		);

		// Owned-string expression temporaries (concat, interpolation, or a call
		// returning a fresh heap string) consumed inline — as a call argument or
		// an operator operand — must be freed when the consuming statement
		// completes. build_and_check_output asserts audit cleanliness (alloc/free
		// balance) on BOTH backends, which is the regression: the aarch64 backend
		// leaked these temps.
		// per iteration: 6 + 3 + 1 + 1 + 1 + 1 + 3 + 1 + 1 = 18; i==0 adds
		// nothing extra here; 3 iterations = 54... plus the first-iteration
		// interpolation-free shapes keep it deterministic.
		batch.test(
			"owned string temps consumed inline do not leak (audit)",
			`
func render = (string a, out string) {
	return "v:" + a
}

func length_of = (string s, out int) {
	return s.length
}

var int n = 0
var int i = 0
while i < 3 {
	// owned expression as a call argument
	n = n + length_of(" " + "hello")
	n = n + length_of(render("a"))
	// owned expression as a comparison operand
	if render("b") == "v:b" { n = n + 1 }
	if " " + "z" == " z" { n = n + 1 }
	if render("x").length > 1 { n = n + 1 }
	if render("p") == render("p") { n = n + 1 }
	// parenthesized (grouped) owned operands
	n = n + length_of(("a" + "b") + "c")
	if ("a" + "b") + "c" == "abc" { n = n + 1 }
	if "abc" == "a" + "bc" { n = n + 1 }
	i = i + 1
}
Console.write("\\{n}")
`,
			"concat_owned_temps_no_leak",
			"54",
		);

		// `!=` with a heap-temp operand dispatches to the string's `eq` and must
		// invert the result — the spill-and-free path on the C backend used to
		// drop the inversion (aarch64 was correct).
		batch.test(
			"ne with owned call operand inverts (audit)",
			`
func render = (string a, out string) {
	return "v:" + a
}

var int hits = 0
var int i = 0
while i < 2 {
	if render("b") != "x" {
		hits = hits + 1
	}
	i = i + 1
}
Console.write("\\{hits}")
`,
			"concat_ne_owned_operand",
			"2",
		);
	});

	describe("temp_string_chain", () => {
		describe("methods chained on a temporary string", () => {
			// `text.to_string().split(...)` on aarch64: `split` returns its List through
			// x8, and building the receiver (a `string_copy` call) clobbered x8 after it
			// was set. The argument case (`split(sep.to_string())`) is the same hazard.
			batch.test(
				"split, substring and replace_all on a temporary",
				`import System

func count = (view string text, out int) {
	const lines = text.to_string().split("\\n").to_list()
	return lines.length
}

func parts = (string auth, out int) {
	const n = auth.length
	const p = auth.substring(7, n).split(".").to_list()
	return p.length
}

func clean = (view string text, out string) {
	return text.to_string().replace_all("a", "b").replace_all("c", "d")
}

func each = (List<string> words, mv out string) {
	var all = ""
	for word of words {
		all = all + word.replace_all("a", "o").to_uppercase()
	}
	return all
}

func by_arg = (string text, view string sep, out int) {
	const p = text.split(sep.to_string()).to_list()
	return p.length
}

pub func main = () {
	var words = List<string>()
	words.push("cat")
	words.push("hat")
	Console.write_line("\\{count("a\\nb\\nc")} \\{parts("Bearer x.y.z")} \\{clean("abcabc")} \\{by_arg("a-b", "-")} \\{each(words)}")
}
`,
				"temp_string_chain",
				"3 3 bbdbbd 2 COTHOT\n",
				{ raw: true, js: true },
			);
		});
	});

	// A string `+` chain builds its result in one allocation: the checker turns
	// `a + ":" + b + "!"` into one `_string_interpolate_N` call (literals folded
	// into the pattern) instead of one new string per `+`.

	function build_code(source: string, arch: "c" | "aarch64"): string {
		const parsed = parse_with_imports(source, { arch });
		expect(parsed.errors).toEqual([]);
		return build(parsed.root, { arch, audit: false }).code;
	}

	/** The asm body of `label` up to its first `ret` (these functions have
	 *  no early returns). */
	function asm_body(code: string, label: string): string {
		const start = code.indexOf(`\n${label}:\n`);
		expect(start).toBeGreaterThanOrEqual(0);
		const end = code.indexOf("\nret\n", start);
		expect(end).toBeGreaterThan(start);
		return code.slice(start, end);
	}

	const CHAINS = `
mv struct Person {
	mv string name
	var int age
}

func make = (int n, out string) {
	return "made" * n
}

func grow = (ref string s, out int) {
	s = s + "-grown"
	return 1
}

func show = (string a, string b, string c, out string) {
	return a + ":" + b + ":" + c + "!"
}

var s = "abc"
const p = Person("pat", 30)
const n = 42
Console.write(show("a", "bb", "ccc") + "\\n")
Console.write("name " + p.name + " age " + n.to_string() + "\\n")
Console.write(make(2) + "|" + make(1) + "|" + s + "\\n")
Console.write(s + "|" + make(1) + "|" + s + "\\n")
var t = s + "-" + s.to_string() + "-" + "\\{n}"
t = t + "+" + t + "+" + t
Console.write(t + "\\n")
var acc = ""
for i of 0 .. 3 {
	acc = acc + i.to_string() + ","
}
Console.write(acc + "\\n")
Console.write("100%" + s + "%s" + s + "\\n")
const total = s + "1" + s + "2" + s + "3" + s + "4" + s + "5" + s + "6" + s + "7" + s + "8"
Console.write(total + "\\n")
const before = s + "<" + s + ">" + grow(ref s).to_string() + s
Console.write(before + "\\n")
Console.write("plain \\{s} field \\{p.name} again \\{s}\\n")
Console.write("order \\{s} \\{grow(ref s)} \\{s}\\n")
`;

	describe("string + chains", () => {
		batch.test(
			"chains print the same text (both backends, audit on)",
			CHAINS,
			"string_concat_flatten",
			"a:bb:ccc!\n" +
				"name pat age 42\n" +
				"mademade|made|abc\n" +
				"abc|made|abc\n" +
				"abc-abc-42+abc-abc-42+abc-abc-42\n" +
				"0,1,2,\n" +
				"100%abc%sabc\n" +
				"abc1abc2abc3abc4abc5abc6abc7abc8\n" +
				"abc<abc>1abc-grown\n" +
				"plain abc-grown field pat again abc-grown\n" +
				"order abc-grown 1 abc-grown-grown\n",
		);

		batch.test(
			"chains and interpolation inside a generic struct's methods",
			`
struct Holder<T> {
	var T value

	pub func tag = (string s, out string) {
		return s + "!"
	}

	pub func show = (self, string a, out string) {
		const s = Holder.tag("hi")
		return a + ":" + s + ":" + a + " \\{s}"
	}
}

const h = Holder<int>(1)
Console.write(h.show("x") + "\\n")
`,
			"string_concat_flatten_generic",
			"x:hi!:x hi!\n",
		);

		const SHOW = `
func show = (string a, string b, string c, out string) {
	return a + ":" + b + ":" + c + "!"
}
Console.write(show("a", "bb", "ccc"))
`;

		test("c: a chain is one call with the literals in its pattern", () => {
			const code = build_code(SHOW, "c");
			const start = code.indexOf("nomen_string main_show(");
			const body = code.slice(start, code.indexOf("\n}\n", start));
			expect(body).toContain('_string_interpolate_3(nomen_str_lit("%s:%s:%s!", 9), a, b, c)');
			expect(body).not.toContain("string_add");
			expect(body).not.toContain("free");
		});

		test("aarch64: a chain is one call", () => {
			// Its result is returned as it is, so the call is a jump and the
			// function has no `ret`.
			const code = build_code(SHOW, "aarch64");
			const start = code.indexOf("\nmain_show:\n");
			expect(start).toBeGreaterThanOrEqual(0);
			const body = code.slice(start, code.indexOf("\n.p2align", start));
			expect(body.match(/\bbl? _string_interpolate_3\b/g)).toEqual(["b _string_interpolate_3"]);
			expect(body).not.toContain("string_add");
			expect(body).not.toContain("free");
		});
	});
});

describe("string_element_borrow", () => {
	const batch = output_batch("string_element_borrow");

	// `ref` element borrows of STRING values — the slot-store gap, closed
	// (FOLLOWUP.md carried the design). A List/Map slot holds a fat,
	// container-OWNED `nomen_string` pair, so a mutable alias must WRITE
	// THROUGH: the new pair is materialized into a temp first (the RHS may
	// read the alias: `s = s.replace_first(...)`), the displaced pair is
	// reclaimed, and the pair is stored into the slot. The displaced free is
	// unconditionally sound here — List/Map slots own their elements
	// (push/set dup) — unlike a `ref string` PARAM, whose caller-side
	// ownership the callee cannot know (that store leaks by convention).
	//
	// Runtime tests run on BOTH backends with the leak auditor on: every
	// displaced pair must balance.

	describe("string element borrow (runtime, both backends)", () => {
		batch.test(
			"a write through a List slot borrow is visible to the container",
			`
import System
pub func main = (Init init) {
	var List<string> ss = List<string>()
	ss.push("first")
	ref string s = ss.at(0)
	Console.write(s)
	s = "second"
	Console.write(" ")
	Console.write(s)
	Console.write(" ")
	Console.write(ss.at_or(0, "?"))
}
`,
			"string_elem_borrow_list_store",
			"first second second",
			{ raw: true, js: true },
		);

		// `s = s + "-more"` reads the alias on the RHS; the store must
		// materialize the new pair into a temp BEFORE freeing the displaced
		// one (freeing first would free what the RHS just read — the exact
		// ordering the slot-store convention exists for).
		batch.test(
			"a self-reading store keeps the old pair readable across the RHS",
			`
import System
pub func main = (Init init) {
	var List<string> ss = List<string>()
	ss.push("head")
	ref string s = ss.at(0)
	s = s + "-more"
	s = s + "-more"
	Console.write(s)
	Console.write(" ")
	Console.write(ss.at_or(0, "?"))
}
`,
			"string_elem_borrow_self_read",
			"head-more-more head-more-more",
			{ raw: true, js: true },
		);

		batch.test(
			"repeated stores in a loop stay balanced",
			`
import System
pub func main = (Init init) {
	var List<string> ss = List<string>()
	ss.push("seed")
	ref string s = ss.at(0)
	var int i = 0
	while i < 5; i += 1 {
		s = "iter\\{i}"
	}
	Console.write(s)
	Console.write(" ")
	Console.write(ss.at_or(0, "?"))
}
`,
			"string_elem_borrow_loop_store",
			"iter4 iter4",
			{ raw: true, js: true },
		);

		batch.test(
			"a Map value borrow stores into the map's own slot",
			`
import System
pub func main = (Init init) {
	var Map<int, string> m = Map<int, string>()
	m.set(1, "one")
	ref string v = m.get_or_panic(1)
	v = "uno"
	Console.write(v)
	Console.write(" ")
	Console.write(m.get_or(1, "?"))
}
`,
			"string_elem_borrow_map_store",
			"uno uno",
			{ raw: true, js: true },
		);
	});

	describe("string element borrow (emitted shape)", () => {
		test("the store materializes a temp, frees the displaced pair, writes through", () => {
			const parsed = parse_program(`
import System
pub func main = (Init init) {
	var List<string> ss = List<string>()
	ss.push("a")
	ref string s = ss.at(0)
	s = "b"
	Console.write(s)
}
`);
			expect(parsed.errors).toEqual([]);
			const result = build(parsed.root, { arch: "c", audit: false });
			expect(result.errors ?? []).toEqual([]);
			// The alias is the slot pointer; the store is temp-first + free + pair store.
			expect(result.code).toContain("nomen_string *s = List_string_slot_ptr(&ss, 0L);");
			expect(result.code).toMatch(
				/nomen_string _store_\d+ = nomen_str_dup\(nomen_str_lit\("b", 1\)\);\nnomen_free\(\(\*s\)\.ptr\);\n\*s = _store_\d+;/,
			);
		});
	});

	describe("string element borrow (checker)", () => {
		test("a set through the container after the lookup invalidates a string borrow", () => {
			const parsed = parse_with_imports(`
var List<string> ss = List<string>()
ss.push("a")
ref string s = ss.at(0)
ss.push("b")
Console.write(s)
`);
			expect(parsed.errors.some((e) => e.message.includes("invalidated"))).toBe(true);
		});

		test("'for ref' over a List binds each string in place", () => {
			const parsed = parse_with_imports(`
var List<string> ss = List<string>()
ss.push("a")
for ref s of ss {
	Console.write(s)
}
`);
			expect(parsed.errors.some((e) => e.message.includes("'ref' iteration"))).toBe(false);
		});
	});
});

describe("short string kernels", () => {
	const batch = output_batch("string_kernels");

	// `==` compares short strings in overlapping words, `hash` takes four bytes a
	// step and the case changes write into a copy: each checked at every length
	// around their steps, against a byte at a time.
	batch.test(
		"equality sees a difference at every position of every length",
		`
const text = "The quick brown fox jumps over the lazy dog, and then it does so once more."
var wrong = 0
for length of 0..text.length {
	const a = text.substring(0, length)
	var b = text.substring(0, length)
	if !(a == b) || a != b {
		wrong += 1
	}
	for i of 0..length {
		if i < b.length && i < a.length {
			b.set(i, '~')
			if a == b || !(b != a) {
				wrong += 1
			}
			b.set(i, a.at(i))
		}
	}
	if !(a == b) || a == text {
		wrong += 1
	}
}
Console.write("\\{text.length} \\{wrong}")
`,
		"equality_every_position",
		"75 0",
		{ audit: true },
	);

	// 0, 1-3, 4-7 and 8 or more bytes hash on their own paths, and a view at
	// any address hashes like a copy of its bytes. All backends agree.
	batch.test(
		"the same bytes hash the same at every length and address",
		`
const text = "The quick brown fox jumps over the lazy dog"
var uint total = 0
var differ = 0
const lengths = text.length + 1
for length of 0..lengths {
	total = total * 31 + text.substring(0, length).hash()
	const start = text.length - length
	if start >= 0 && start <= text.length {
		const tail = text.substring(start, text.length)
		if tail.hash() != text.slice(start, text.length).hash() {
			differ += 1
		}
	}
}
Console.write("\\{"".hash()} \\{"abc".hash()} \\{"hello".hash()} \\{total} \\{differ}")
`,
		"hash_every_length",
		"0 6835686386461847875 13915314703840362986 8029284058142142771 0",
		{ audit: true, js: true },
	);

	batch.test(
		"a one-byte search looks at every position from its start",
		`
const text = "a,b,,cd,"
var found = ""
var from = 0
while true {
	const at = text.index_of_from(",", from)
	if at < 0 {
		break
	}
	found = found + "\\{at} "
	from = at + 1
}
Console.write("\\{found}| \\{text.index_of("d")} \\{text.index_of("x")} \\{"".index_of(",")} \\{text.index_of(",,")} \\{text.index_of("d,")} \\{text.index_of("d,e")} ")
Console.write("\\{text.split(",").to_list().length} \\{text.split(",,").to_list().length} \\{"é,ü".split(",").to_list().at_or_panic(1)}")
`,
		"one_byte_search",
		"1 3 4 7 | 6 -1 -1 3 6 -1 5 2 ü",
		{ audit: true },
	);

	// The separators are counted eight bytes at a time first: every length and
	// position around a word, bytes one bit away from the separator, and UTF-8.
	batch.test(
		"split finds every separator at any length",
		`
var wrong = 0
for n of 0..20 {
	for step of 1..5 {
		var sb = StringBuilder()
		var expected = 1
		for i of 0..n {
			switch {
				case i % step == 0 {
					sb.append(",")
					expected += 1
				}
				case i % 2 == 0 {
					sb.append("-")
				}
				case _ {
					sb.append("¬")
				}
			}
		}
		const text = sb.to_string()
		if text.split(",").to_list().length != expected {
			wrong += 1
		}
	}
}
Console.write("\\{wrong} \\{",,,,,,,,,,,,,,,,".split(",").to_list().length} \\{"a,b,c,d,e,f,g,h,i".split(",").to_list().at_or_panic(8)}")
`,
		"split_counts",
		"0 17 i",
		{ audit: true },
	);

	batch.test(
		"changing case touches the 26 letters and nothing else",
		`
func flipped = (string text, int first, out string) {
	var result = text.copy()
	for i of 0..text.length {
		if i < result.length {
			const c = text.at(i) as int
			if c >= first && c < first + 26 {
				result.set(i, (c ^ 32) as char)
			}
		}
	}
	return result
}

// Every byte value, at each place in a word and in the tail after the words.
var every = ""
for i of 0..256 {
	every = every + "x"
}
for i of 0..256 {
	if i < every.length {
		every.set(i, i as char)
	}
}
var wrong = 0
for start of 0..9 {
	for length of 0..(257 - start) {
		const part = every.substring(start, start + length)
		if part.to_lowercase() != flipped(part, 65) || part.to_uppercase() != flipped(part, 97) {
			wrong += 1
		}
	}
}
Console.write("\\{every.length} \\{wrong}")
`,
		"case_every_byte",
		"256 0",
		{ audit: true },
	);

	batch.test(
		"changing case leaves the receiver alone",
		`
const text = "aZ@[\`{ Mixed"
const lower = text.to_lowercase()
const upper = text.to_uppercase()
Console.write("\\{text}|\\{lower}|\\{upper}|\\{"".to_lowercase()}|\\{"LIT".to_lowercase()}")
`,
		"case_copies",
		"aZ@[`{ Mixed|az@[`{ mixed|AZ@[`{ MIXED||lit",
		{ audit: true },
	);
});

describe("the known length of a string literal", () => {
	const check_body = (body: string): string[] =>
		parse_raw(`import System\n\npub func main = () {\n${body}\n}\n`).errors.map((e) => e.code);

	test.each([
		["at its declaration", `\tconst s = "\\n\\n"\n\ts.at(2)`],
		["after an assignment", `\tvar s = "abc"\n\ts = "\\n\\n"\n\ts.at(2)`],
	])("an escape is one byte: %s", (_, body) => {
		expect(check_body(body)).toEqual(["parameter_constraint_not_satisfied"]);
		expect(check_body(body.replace("at(2)", "at(1)"))).toEqual([]);
	});

	test("a loop over one with escapes and wide characters", () => {
		expect(check_body(`\tconst s = "\\n\\té"\n\tfor i of 0..s.length {\n\t\ts.at(i)\n\t}`)).toEqual(
			[],
		);
	});
});
