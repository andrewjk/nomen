import { expect, test } from "vite-plus/test";

import build from "../src/build";
import { output_batch } from "./output_batch";
import { parse_raw } from "./parse_with_imports";

const batch = output_batch("literal_cond_branch");

// A condition comparing a plain scalar against an integer literal branches
// straight off the value's register on aarch64 (emit_literal_cond_branch):
// `cbz`/`cbnz` for `== 0` / `!= 0`, `cmp #k` / `cmn #k` for small literals,
// on either side of the operator.

const probe = `
import System
func probe = (int a, int b, out int) {
	var n = 0
	var x = a
	while x != 0 {
		if x >= 10 {
			n += 2
		}
		if x == -1 {
			n += 3
		}
		if 5 < b {
			n += 5
		}
		x = x / 2
	}
	if a == 0 {
		n += 7
	}
	return n
}
pub func main = () {
	Console.write_line("\\{probe(37, 6)} \\{probe(-3, 1)} \\{probe(0, 9)}")
}
`;

function body_of(code: string, name: string): string {
	const start = code.indexOf(`\n${name}:`);
	expect(start).toBeGreaterThan(-1);
	return code.slice(start, code.indexOf("\nret\n", start));
}

test("literal compares branch off the value register", () => {
	const parsed = parse_raw(probe, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const built = build(parsed.root, { arch: "aarch64" });
	const fn = body_of(built.code, "probe");
	expect(fn).toMatch(/cbz x\d+, \.end_while_\d+/);
	expect(fn).toMatch(/cmp x\d+, #10\nb\.lt /);
	expect(fn).toMatch(/cmn x\d+, #1\nb\.ne /);
	// `5 < b` is `b > 5`, false → skip.
	expect(fn).toMatch(/cmp x\d+, #5\nb\.le /);
	expect(fn).toMatch(/cbnz x\d+, end_\d+/);
	// No materialized boolean for any of them.
	expect(fn).not.toContain("cset");
});

// probe(37): x = 37, 18, 9, 4, 2, 1 → x >= 10 twice (+4), b > 5 six
// times (+30) = 34. probe(-3): x = -3, -1 → x == -1 once (+3) = 3.
// probe(0): no iterations, a == 0 (+7) = 7.
batch.test(
	"behavioral: literal compares (both backends)",
	probe,
	"literal_cond_branch",
	"34 3 7\n",
	{ raw: true },
);

batch.test(
	"behavioral: unsigned and negative literals (both backends)",
	`
import System
func classify = (uint64 u, int s, out int) {
	var r = 0
	if u > 4000 {
		r += 1
	}
	if u != 0 {
		r += 10
	}
	if s < -4095 {
		r += 100
	}
	if s <= -4095 {
		r += 1000
	}
	if s > -2 {
		r += 10000
	}
	return r
}
pub func main = () {
	Console.write_line("\\{classify(4001, -4095)} \\{classify(0, -1)} \\{classify(7, -5000)}")
}
`,
	"literal_cond_branch_signs",
	"1011 10000 1110\n",
	{ raw: true },
);

// Range tests on one variable fold to one unsigned compare on aarch64
// (emit_range_cond_branch): `x >= lo && x <= hi` is `(x - lo) <=u (hi - lo)`.
const range_probe = `
import System
func classify = (int c, out int) {
	var r = 0
	if c >= 48 && c <= 57 {
		r += 1
	}
	if c < 10 || c > 20 {
		r += 2
	}
	if 0 <= c && c < 5 {
		r += 4
	}
	if c > 3 && c < 7 {
		r += 8
	}
	if !(c >= 1 && c <= 2) {
		r += 16
	}
	return r
}
func digits = (out int) {
	var w = 0
	var c = -3
	while c <= 60; c += 1 {
		const d = c >= 48 && c <= 57
		if d {
			w += c
		}
	}
	return w
}
pub func main = () {
	var tot = 0
	var c = -3
	while c <= 60; c += 1 {
		tot = (tot * 3 + classify(c)) % 1000000007
	}
	var u = 0
	var uint64 v = 0
	while v < 9; v += 1 {
		if v >= 2 && v <= 4 {
			u += 1
		}
	}
	Console.write_line("\\{tot} \\{u} \\{digits()}")
}
`;

test("range tests fold to one unsigned compare", () => {
	const parsed = parse_raw(range_probe, { arch: "aarch64" });
	expect(parsed.errors).toEqual([]);
	const built = build(parsed.root, { arch: "aarch64" });
	const fn = body_of(built.code, "classify");
	expect(fn).toMatch(/sub x\d+, x\d+, #48\ncmp x\d+, #9\ncsinc x\d+, x\d+, x\d+, hi/);
	expect(fn).toMatch(/sub x\d+, x\d+, #10\ncmp x\d+, #10\nb\.ls /);
	expect(fn).toMatch(/cmp x\d+, #4\nb\.hi /);
});

batch.test(
	"behavioral: range tests (both backends)",
	range_probe,
	"range_cond_branch",
	"377659455 3 525\n",
	{ raw: true },
);

// Behavioural coverage for constant-set and &&/|| comparison chains.
const cond_chain_probe = `
import System

func set_classify = (int c, out int) {
	var n = 0
	if c == 32 || c == 9 || c == 10 || c == 13 {
		n += 1
	}
	if c == 1 || c == 2 || c == 4 || c == 8 {
		n += 2
	}
	return n
}

func logic = (int a, int b, int c, out int) {
	var n = 0
	if a > 1 && b < 3 {
		n += 1
	}
	if a <= 2 || b >= 4 || c != 0 {
		n += 2
	}
	if !(a > 1 && b < 3) {
		n += 4
	}
	return n
}

pub func main = () {
	var sum = 0
	var c = -1
	while c <= 40; c += 1 {
		sum += set_classify(c)
	}
	Console.write_line("\\{sum} \\{logic(2, 1, 0)} \\{logic(0, 5, 0)} \\{logic(2, 1, 3)} \\{logic(5, 9, 7)}")
}
`;

batch.test(
	"behavioral: constant-set and comparison chains (both backends)",
	cond_chain_probe,
	"cond_chain",
	"12 3 6 3 6\n",
	{ raw: true },
);
