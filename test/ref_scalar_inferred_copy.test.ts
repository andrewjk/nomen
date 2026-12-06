import { expect, test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";
import parse_with_imports from "./parse_with_imports";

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

// The same holds for a value struct (`var c = p` over `ref P p`); an owning
// struct's copy from a `ref` source must be spelled, like any bare copy.
test("an inferred copy of a ref struct is a value copy", async () => {
	await build_and_check_output(
		`import System

struct P {
	var int x
}

func bump = (ref P p, out int) {
	var c = p
	c.x += 1
	return c.x * 100 + p.x
}

pub func main = () {
	var p = P(5)
	Console.write_line(bump(ref p).to_string())
}
`,
		"ref_struct_inferred_copy",
		"605\n",
		true,
		{ js: true, audit: true },
	);
});

test("copying an owning struct out of a ref param must be spelled", () => {
	const parsed = parse_with_imports(`mv struct Named {
	mv string name
}
func f = (ref Named n) {
	var a = n
	var Named b = n
	var c = Named("x")
	c = n
	var d = n.copy()
}`);
	const msg = "cannot copy 'Named' by value — it owns heap resources; use .copy() or mv";
	expect(parsed.errors.map((e) => e.message)).toEqual([msg, msg, msg]);
});
