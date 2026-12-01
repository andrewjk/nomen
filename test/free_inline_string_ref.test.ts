import { expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import check_output from "./check_output";
import { parse_raw } from "./parse_with_imports";

// A loop-free free function with a borrowed `string` param and a `ref int`
// param splices at its call sites on aarch64: both params are homed in
// frame slots exactly as the standalone prologue homes them
// (build_inline_function), and `s.at(i)` on the string param is the inline
// byte load, not a call. A call-free splice then moves those slots into
// spare caller-saved registers (asm_splice_slots.ts), so a single scan loop
// splices too; a body with two loops keeps the call.

const bump_space = `
func bump_space = (string s, ref int pos) {
	var int i = pos
	if i < 0 || i >= s.length {
		return
	}
	if s.at(i) == ' ' {
		pos = i + 1
	}
}
`;

const skip_ws = `
func skip_ws = (string s, ref int pos, int len) {
	while pos < len {
		var int i = pos
		if i < 0 || i >= s.length {
			return
		}
		var int code = s.at(i) as int
		if code == 32 || code == 9 || code == 10 || code == 13 {
			pos = i + 1
		} else {
			return
		}
	}
}
`;

function main_body(asm: string): string {
	const start = asm.indexOf("\n_main:");
	expect(start).toBeGreaterThan(-1);
	return asm.slice(start, asm.indexOf("\nret\n", start));
}

function build_main(decls: string, body: string, audit = false) {
	const parsed = parse_raw(
		`
import System
${decls}
pub func main = () {
${body}
}
`,
		{ arch: "aarch64" },
	);
	expect(parsed.errors).toEqual([]);
	const built = build(parsed.root, { arch: "aarch64", audit });
	expect(built.errors ?? []).toEqual([]);
	return built;
}

test("a loop-free string + ref int function splices into its caller", () => {
	const built = build_main(
		bump_space,
		`	const s = " word"
	var pos = 0
	bump_space(s, ref pos)
	Console.write_line("\\{pos}")`,
	);
	expect(main_body(built.code)).not.toContain("bl bump_space");
	// The definition stays for other callers.
	expect(built.code).toContain("bump_space:");
});

test("a one-loop scan splices with its params in registers", () => {
	const built = build_main(
		skip_ws,
		`	const s = "   word"
	var pos = 0
	skip_ws(s, ref pos, s.length)
	Console.write_line("\\{pos}")`,
	);
	const body = main_body(built.code);
	expect(body).not.toContain("bl skip_ws");
	expect(body).not.toContain("splice_slots");
	// The loop reads the string pointer and pos address from registers,
	// not from their frame homes.
	const loop = body.slice(body.indexOf("\n.while_"), body.indexOf("\n.end_while_"));
	expect(loop).toContain("ldrb");
	expect(loop).not.toMatch(/ldp? x\d+, (?:x\d+, )?\[x29/);
});

test("a frame-homed body with two loops keeps the call", () => {
	const built = build_main(
		`
func skip_twice = (string s, ref int pos, int len) {
	while pos < len {
		var int i = pos
		if i < 0 || i >= s.length || s.at(i) != ' ' {
			break
		}
		pos = i + 1
	}
	while pos < len {
		var int i = pos
		if i < 0 || i >= s.length || s.at(i) != '-' {
			break
		}
		pos = i + 1
	}
}
`,
		`	const s = "  --word"
	var pos = 0
	skip_twice(s, ref pos, s.length)
	Console.write_line("\\{pos}")`,
	);
	expect(main_body(built.code)).toContain("bl skip_twice");
});

test("behavioral: spliced scan loop advances the caller's position (both backends)", async () => {
	const input = `
import System
${skip_ws}
pub func main = () {
	const t = " \\t x  y"
	var pos = 0
	skip_ws(t, ref pos, t.length)
	var first = pos
	pos += 1
	skip_ws(t, ref pos, t.length)
	Console.write_line("\\{first} \\{pos}")
}
`;
	await build_and_check_output(input, "free_inline_string_ref_loop", "3 6\n", true);
});

test("a heap string argument is still freed once after the splice (audit)", async () => {
	const built = build_main(
		`${bump_space}
func pad = (int n, out string) {
	return " \\{n}"
}`,
		`	var pos = 0
	bump_space(pad(7), ref pos)
	Console.write_line("\\{pos}")`,
		true,
	);
	expect(main_body(built.code)).not.toContain("bl bump_space");
	// pad(7)'s result is a scoped temp: the audit build reports a leak or a
	// double free if the splice skipped or repeated its release.
	await check_output("free_inline_string_ref_heap_arg", built, "1\n", {
		arch: "aarch64",
		audit: true,
	});
});

test("behavioral: spliced bump_space advances the caller's position (both backends)", async () => {
	const input = `
import System
${bump_space}
pub func main = () {
	const t = "   x y"
	var pos = 0
	bump_space(t, ref pos)
	bump_space(t, ref pos)
	var moved = 0
	var i = 0
	while i < 3; i += 1 {
		var before = pos
		bump_space(t, ref pos)
		if pos != before {
			moved += 1
		}
	}
	Console.write_line("\\{pos} \\{moved}")
}
`;
	await build_and_check_output(input, "free_inline_string_ref", "3 1\n", true);
});
