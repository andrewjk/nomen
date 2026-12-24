import { expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { compile_module } from "./spec/_helpers";

const batch = output_batch("result_returns");

// What an `out T ! E` function returns, and what an unwrap takes. Run under --audit.
batch.test(
	"return an inline if, match or switch",
	`
error Bad {
	case bad
}
mv struct Ow {
	mv string s
}
func f = (int n, out int ! Bad) => if n > 0 -> 1 else -> n
func g = (int n, out string ! Bad) => if n > 0 -> "a\\{n}" else -> "lit"
func h = (int n, out int ! Bad) {
	return match n {
		case 1 -> 10
		case _ -> 20
	}
}
func o = (int n, mv out Ow ! Bad) {
	return if n > 0 -> Ow("o") else -> Ow("p\\{n}")
}
func s = (int n, out string ! Bad) {
	return switch {
		case n == 1 -> "one"
		case _ -> "x\\{n}"
	}
}

for i of 0 .. 2 {
	Console.write_line("\\{f(i) !! 9} \\{g(i) !! "q"} \\{h(i) !! 9} \\{(o(i) !! Ow("z")).s} \\{s(i) !! "q"}")
}
`,
	"result_returns_a3",
	"0 lit 20 p0 x0\n1 a1 10 o one\n",
	{ audit: true, js: true },
);

batch.test(
	"return a moved struct",
	`
mv struct Ow {
	mv string s
}
error Bad {
	case bad
}
func f = (int n, mv out Ow ! Bad) {
	if n == 9 {
		return .bad
	}
	const x = Ow("p\\{n}")
	return mv x
}
func g = (int n, mv out Ow ! Bad) {
	const x = Ow("g\\{n}")
	return x
}
func h = (int n, out int ! Bad) {
	return f(n)!.s.length + f(n)!.s.length
}

Console.write_line((f(0) !! Ow("z\\{1}")).s)
Console.write_line((f(9) !! Ow("z\\{1}")).s)
Console.write_line((g(3) !! Ow("z\\{1}")).s)
Console.write_line("\\{h(1) !! 3} \\{h(9) !! 3}")
`,
	"result_returns_w1",
	"p0\nz1\ng3\n4 3\n",
	{ audit: true, js: true },
);

batch.test(
	"read a field of an unwrapped struct",
	`
mv struct Ow {
	mv string s
}
error Bad {
	case bad
}
func f = (int n, mv out Ow ! Bad) {
	if n == 9 {
		return .bad
	}
	return Ow("p\\{n}")
}
func len = (string s, out int) => s.length
func h = (int n) {
	Console.write_line((f(n) !! return).s)
	if (f(n) !! Ow("c")).s == "p1" && len((f(n + 8) !! Ow("cc")).s) == 2 {
		Console.write_line("yes")
	}
	const t = try f(n) catch {
		case .bad -> Ow("k")
	}
	Console.write_line(t.s)
}

h(1)
h(9)
`,
	"result_returns_w3",
	"p1\nyes\np1\n",
	{ audit: true, js: true },
);

batch.test(
	"number literals in the arms of an if, match or switch",
	`
error Bad {
	case bad
}
func f = (int n, out int8 ! Bad) {
	return if n > 0 -> 1 else -> -2
}
func g = (int n, out float32 ! Bad) => if n > 0 -> 2.5 else -> 1.5
func m = (int n, out int8 ! Bad) {
	return match n {
		case 1 -> 5
		case _ -> 6
	}
}
func s = (int n, out uint16) {
	return switch {
		case n == 1 -> 65535
		case _ -> 0
	}
}
func arg = (uint8 a) {
	Console.write_line("\\{a}")
}

const n = "a".length
Console.write_line("\\{f(n) !! 9} \\{f(0) !! 9} \\{g(n) !! 0.0} \\{m(n) !! 0} \\{s(n)} \\{s(2)}")
const int8 q = if n > 0 -> -1 else -> 4
var uint16 u = 3
u = if n > 0 -> 40000 else -> 2
Console.write_line("\\{q} \\{u}")
arg(if n > 0 -> 200 else -> 1)
`,
	"result_returns_literals",
	"1 -2 2.5 5 65535 0\n-1 40000\n200\n",
	{ audit: true, js: true },
);

batch.test(
	"?? on a grouped !!",
	`
error Bad {
	case bad
}
func f = (int n, out int? ! Bad) {
	if n == 0 {
		return .bad
	}
	if n == 1 {
		return null
	}
	return n
}

Console.write_line("\\{(f(0) !! 3) ?? 7} \\{(f(1) !! 3) ?? 7} \\{(f(2) !! 3) ?? 7}")
`,
	"result_returns_grouped",
	"3 7 2\n",
	{ audit: true, js: true },
);

test("a literal that doesn't fit the success type is an error", () => {
	const input = `
error Bad {
	case bad
}
func f = (out int8 ! Bad) {
	return 300
}
func g = (int n, out int8 ! Bad) => if n > 0 -> 1 else -> 300
func h = (ref int8? s) {
	s = 200
}
`;
	expect(compile_module(input).map((e) => e.code)).toEqual(Array(3).fill("type_mismatch"));
});
