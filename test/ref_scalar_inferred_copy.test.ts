import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// An inferred binding of a `ref` scalar parameter (`var i = pos` over
// `ref int pos`) copies the value, like the annotated `var int i = pos`.
// The inferred type used to keep the `ref`, so the binding aliased the
// parameter — and on aarch64 held the pointer itself as its value.

test("an inferred copy of a ref int/float/bool is a value copy", async () => {
	await build_and_check_output(
		`import System

func skip_spaces = (string s, ref int pos) {
	var i = pos
	while i >= 0 && i < s.length {
		const code = s.at(i) as int
		if code != 32 {
			break
		}
		i += 1
	}
	pos = i
}

func bump = (ref int n, out int) {
	var c = n
	c += 1
	return c * 10 + n
}

func half = (ref float f) {
	var g = f
	g = g / 2.0
	f = g
}

func flip = (ref bool b) {
	var c = b
	b = !c
}

pub func main = () {
	const s = "   x"
	var p = 0
	skip_spaces(s, ref p)
	var n = 4
	const r = bump(ref n)
	var f = 3.0
	half(ref f)
	var b = false
	flip(ref b)
	Console.write_line("\\{p} \\{r} \\{n} \\{f} \\{b}")
}
`,
		"ref_scalar_inferred_copy",
		"3 54 4 1.5 true\n",
		true,
		{ js: true, audit: true },
	);
});
