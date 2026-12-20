import { output_batch } from "./output_batch.ts";

const batch = output_batch("expression_temps");

// Bugs the random programs of test/differential found.

// aarch64: the scan that decides whether a local may sit in a register that
// calls overwrite skipped a `switch`'s cases, so `kept` was lost in `work`.
batch.test(
	"a local keeps its value over a call inside a switch expression",
	`
func step = (int a, int b, out int) {
	var t = a
	for i of 0..b {
		t = t * 3 + i
		if t > 1000 {
			t -= 999
		}
	}
	return t
}
func work = (int a, int b, out int) {
	var t = a
	if a > 3 {
		t += step(a, b)
		t -= step(b, a)
	}
	return t
}
func keep = (int x0, int x1, out int) {
	var kept = x0
	kept = 1
	var other = (switch { case (work(x1, x1) as uint32) <= (65535 as uint32) -> (7 * x0) case _ -> (x0 >> 63) })
	return kept
}
Console.write("\\{keep(5, 3)} \\{keep(5, 13)}")
`,
	"switch_call_keeps_local",
	"1 1",
);

// C: the bound's temporaries landed inside its own declaration. aarch64
// leaked an owned one on every run of the loop.
batch.test(
	"a range bound that needs temporaries",
	`
func size = (string s, out int) {
	return s.length
}
func count = (int x, string t, out int) {
	var int[8] a = [1, 2, 3, 4, 5, 6, 7, 8]
	var n = 0
	for i of 0..(a.at(x & 7) & 7) {
		n += i
	}
	for i of a.at(x & 1)..a.at(x & 7) {
		n += 10
		for j of 0..size(t + "ab") {
			n += 100
			if j == 3 {
				break
			}
		}
		if i == 3 {
			return n
		}
	}
	return n
}
Console.write("\\{count(3, "xyz")} \\{count(2, "q")}")
`,
	"range_bound_temps",
	"826 623",
);

// C: a switch expression's condition built as if it were the result.
batch.test(
	"a switch expression's condition with a call after &&",
	`
func f = (int a, int b, out int) {
	return a * b + 70
}
func g = (int x, uint8 v, out uint8) {
	var r = v
	r = (switch { case x > 2 && (x - 5) < f((v as int), x) -> v * 2 case _ -> v })
	switch {
		case x > 2 && (x - 5) < f((v as int), x) {
			r += 1
		}
	}
	return r
}
Console.write("\\{g(3, 7)} \\{g(0, 1)}")
`,
	"switch_condition_temps",
	"15 1",
);
