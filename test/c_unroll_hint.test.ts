import { expect, test } from "vite-plus/test";

import build from "../src/build";
import build_and_check_output from "./build_and_check_output";
import { parse_raw } from "./parse_with_imports";

// The C backend marks counted loops with a small literal bound
// (`while i < 5; i += 1`) for clang's full unroll: nbody's pair loop then
// keeps its iterations in registers and vectorizes sqrt/div across pairs.
// The prelude defines NOMEN_UNROLL (empty off clang) and silences the
// "unable to unroll" diagnostic for loops clang can't prove.

const SOURCE = `
func small = (ref int[5] a, out int) {
	var total = 0
	var i = 0
	while i < 5; i += 1 {
		var j = i + 1
		while j < 5; j += 1 {
			total += a.at(i) * a.at(j)
		}
	}
	return total
}

func big = (ref int[5] a, int n, out int) {
	var total = 0
	var i = 0
	while i < n; i += 1 {
		total += i
	}
	var k = 0
	while k < 100; k += 1 {
		total += k
	}
	var m = 0
	while m < 4; m += 2 {
		total += m
	}
	return total + a.at(0)
}

pub func main = (Init init) {
	var int[5] a = [1, 2, 3, 4, 5]
	Console.write("\\{small(ref a)} \\{big(ref a, 3)}\\n")
}
`;

function c_code(): string {
	const parsed = parse_raw(`import System\n${SOURCE}`, {});
	expect(parsed.errors).toEqual([]);
	return build(parsed.root, { arch: "c" }).code;
}

function body_of(code: string, name: string): string {
	const start = code.indexOf(`${name}(`);
	const end = code.indexOf("\n}\n", start);
	return code.slice(start, end);
}

test("small literal-bound counted loops get the unroll hint", () => {
	const code = c_code();
	expect(code).toContain('#define NOMEN_UNROLL _Pragma("clang loop unroll(full)")');
	// Both loops of the pair walk: the outer by its bound, the inner too
	// (clang proves its trip count once the outer is unrolled).
	expect(body_of(code, "long small").match(/NOMEN_UNROLL/g)?.length).toBe(2);
});

test("variable, large or strided bounds don't", () => {
	expect(body_of(c_code(), "long big")).not.toContain("NOMEN_UNROLL");
});

test("behavioral: hinted loops compute the same result", async () => {
	await build_and_check_output(`import System\n${SOURCE}`, "c_unroll_hint", "85 4956\n", true);
});

// A variable-stride walk (nsieve's `while j < n; j += i`) gets
// NOMEN_NO_INTERLEAVE: with signed induction clang interleaves it and hoists
// the trip-count division into the enclosing loop. A stride loop that
// updates a scalar local keeps interleaving (that is where it adds ILP), and
// literal steps are left alone.
const STRIDE_SOURCE = `
func walk = (ref int[8] a, int step, out int) {
	var j = 0
	while j < 8; j += step {
		a.set(j, 0)
	}
	var total = 0
	var k = 0
	while k < 8; k += step {
		total += a.at(k)
	}
	var m = 0
	while m < 8; m += 3 {
		a.set(m, 1)
	}
	return total + a.at(3)
}

pub func main = (Init init) {
	var int[8] a = [1, 2, 3, 4, 5, 6, 7, 8]
	Console.write("\\{walk(ref a, 2)}\\n")
}
`;

test("only a variable-stride walk with no scalar update gets the no-interleave hint", () => {
	const parsed = parse_raw(`import System\n${STRIDE_SOURCE}`, {});
	expect(parsed.errors).toEqual([]);
	const code = build(parsed.root, { arch: "c" }).code;
	expect(code).toContain('#define NOMEN_NO_INTERLEAVE _Pragma("clang loop interleave(disable)")');
	expect(body_of(code, "long walk").match(/NOMEN_NO_INTERLEAVE/g)?.length).toBe(1);
});

test("behavioral: the no-interleave walk computes the same result", async () => {
	await build_and_check_output(
		`import System\n${STRIDE_SOURCE}`,
		"c_no_interleave_hint",
		"1\n",
		true,
	);
});
