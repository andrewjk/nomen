import path from "node:path";

import { describe, expect, test } from "vite-plus/test";

import build from "../src/build";
import { get_library } from "../src/lib";
import parse from "../src/parse";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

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
	test("append overloads: int, negative, char, float, string", async () => {
		await build_and_check_output(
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
	});

	test("append matches to_string text for the int extremes", async () => {
		await build_and_check_output(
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
	});

	// The aarch64 kernel builds the digits in three registers (1-8, 9-16,
	// 17-20) and lays them down with 8-byte stores: every digit count, both
	// signs, and a buffer that has to grow mid-way.
	test("append_int renders every digit count", async () => {
		const values: bigint[] = [0n];
		let p = 1n;
		for (let d = 1; d <= 18; d++) {
			values.push(p, p * 10n - 1n, -p, -(p * 10n - 1n));
			p *= 10n;
		}
		// 19 digits: 10^18 up to the int64 extremes.
		values.push(p, -p, 9223372036854775807n, -9223372036854775807n);
		const lines = values.map((v) => `sb.append_int(${v})\nsb.append_char(' ')`).join("\n");
		await build_and_check_output(
			`
var sb = StringBuilder()
${lines}
sb.append_int(-9223372036854775807 - 1)
Console.write(sb.to_string())`,
			"sb_append_int_digit_counts",
			`${values.map((v) => v.toString()).join(" ")} -9223372036854775808`,
		);
	});

	test("direct append_int / append_float primitives agree with append", async () => {
		await build_and_check_output(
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
});

describe("single-pass interpolation", () => {
	test("mixed numeric and string arguments", async () => {
		await build_and_check_output(
			`
var string s = "abc"
var int n = -123
Console.write("\\{s}:\\{n}:\\{s.length}:\\{1.25}")`,
			"interp_mixed",
			"abc:-123:3:1.25",
		);
	});

	test("high arity (stack-passed argument pairs)", async () => {
		await build_and_check_output(
			`
Console.write("\\{1}-\\{2}-\\{3}-\\{4}-\\{5}-\\{6}-\\{7}-\\{8}-\\{9}-\\{10}")`,
			"interp_high_arity",
			"1-2-3-4-5-6-7-8-9-10",
		);
	});

	test("a literal '%' in the source text is copied verbatim", async () => {
		// The old snprintf-based helper consumed '%' as a format directive
		// (`"100%"` lost the sign, and `"%d"` read a garbage argument).
		await build_and_check_output(
			`
Console.write("100% of \\{21 + 21}")`,
			"interp_literal_percent",
			"100% of 42",
		);
	});

	test("empty rendered arguments", async () => {
		await build_and_check_output(
			`
var string empty = ""
Console.write("[\\{empty}]\\{""}")`,
			"interp_empty_args",
			"[]",
		);
	});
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
		expect(interp).toContain("bl _malloc");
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
		test("length, ends_with, chomp, truncate", async () => {
			const input = `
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
`;
			await build_and_check_output(
				input,
				"string_builder_readback_trim",
				"13\new:yes\new2:no\n12\n<p>\n0\ndone\n",
			);
		});

		test("take_since extracts a section and rewinds the mark", async () => {
			const input = `
var StringBuilder sb = StringBuilder()
sb.seed("abcXYZ")
var string mid = sb.take_since(3)
Console.write_line(mid)
Console.write_line(sb.to_string())
Console.write_line(sb.length().to_string())
Console.write_line("done")
`;
			await build_and_check_output(input, "string_builder_take_since", "XYZ\nabc\n0\ndone\n");
		});

		test("to_string resets the builder for reuse", async () => {
			// to_string transfers the buffer; before the fix len/cap stayed stale,
			// so a later append skipped the grow (stale cap) and memcpy'd into the
			// null buffer (SIGSEGV). Reuse must yield a valid empty builder.
			const input = `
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
`;
			await build_and_check_output(
				input,
				"string_builder_reuse_after_to_string",
				"first: hello\nsecond: world\n0\n[!]\n",
			);
		});
	});
});

describe("string_builder_view", () => {
	describe("StringBuilder view appending and seeding", () => {
		test("append_string_view takes slices without copies", async () => {
			const input = `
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
`;
			await build_and_check_output(
				input,
				"string_builder_append_view",
				"[llo w]\n[hello world]\n[]\n",
			);
		});

		test("seed replaces the buffer with a slice copy", async () => {
			const input = `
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
`;
			await build_and_check_output(
				input,
				"string_builder_seed",
				"[hello]\n[ worl]\n[hello world]\n[]\n",
			);
		});

		test("seeded builder is independent of its source", async () => {
			const input = `
var string src = "abc"
var sb = StringBuilder()
sb.seed(src.slice(0, 3))
src.set(0, 'X')
Console.write("[" + sb.to_string() + "]\\n")
`;
			await build_and_check_output(input, "string_builder_seed_owned", "[abc]\n");
		});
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
