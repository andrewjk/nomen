import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

// A local that is read after a call must not sit in a register the call may
// overwrite. The checker splits a call's arguments out in front of the
// statement, so a `return`, `if`, loop or `switch` makes calls its own
// expression doesn't show; a loop's condition makes them on every pass.
// `burn` uses every scratch register there is.
const HELPERS = `
func burn = (int a, int b, out int) {
	var p = a + 1
	var q = b + 2
	var r = a * 3
	var s = b * 5
	var t = a - b
	var u = a + b
	var v = a * b
	for i of 0..3 {
		p = (p * 7 + q) % 1009
		q = (q * 5 + r) % 1013
		r = (r * 3 + s) % 1019
		s = (s + t * 2) % 1021
		t = (t + u) % 1031
		u = (u + v) % 1033
		v = (v + p) % 1039
	}
	return (p + q + r + s + t + u + v) % 10
}

func pad = (int n, out string) {
	if burn(n, 1) > 100 {
		return "?"
	}
	if n < 10 {
		return "0\\{n}"
	}
	return "\\{n}"
}
`;

describe("locals read after a call keep their value", () => {
	const batch = output_batch("locals_across_calls");

	batch.test(
		"calls joined in a return",
		`${HELPERS}
func stamp = (int yoe, int era, int mp, int day, out string) {
	var month = mp + 3
	if mp >= 10 {
		month = mp - 9
	}
	var year = yoe + era * 400
	if month <= 2 {
		year += 1
	}
	return pad(year) + pad(month) + pad(day) + "T"
}
Console.write_line(stamp(13, 5, 2, 24))
Console.write_line(stamp(13, 5, 10, 7))
`,
		"locals_return",
		"20130524T\n20140107T\n",
		{ audit: true, js: true },
	);

	batch.test(
		"calls compared in an if and a switch",
		`${HELPERS}
func both = (int a, int b, out int) {
	const x = a * 3 + 1
	const y = b * 5 + 2
	var total = 0
	if pad(x) == pad(y) {
		total = 1000
	}
	total += x * 100 + y
	switch {
		case pad(y) == pad(x + 1) {
			total += 7
		}
		case pad(x) == pad(y - 2) {
			total += x * 1000
		}
	}
	return total + y
}
Console.write_line("\\{both(3, 1)} \\{both(2, 1)} \\{both(4, 3)}")
`,
		"locals_conditions",
		"1014 1714 1334\n",
		{ audit: true, js: true },
	);

	batch.test(
		"a loop whose condition calls",
		`${HELPERS}
func walk = (int start, out int) {
	var a = start + 0
	var b = start + 1
	var c = start + 2
	var d = start + 3
	var e = start + 4
	var f = start + 5
	var g = start + 6
	var h = start + 7
	var i = start + 8
	var j = start + 9
	var k = start + 10
	var l = start + 11
	var m = start + 12
	var n = start + 13
	var steps = 0
	while steps < 4 && burn(steps, start) < 100 {
		a += b % 7 + 0
		b += c % 7 + 1
		c += d % 7 + 2
		d += e % 7 + 3
		e += f % 7 + 4
		f += g % 7 + 5
		g += h % 7 + 6
		h += i % 7 + 7
		i += j % 7 + 8
		j += k % 7 + 9
		k += l % 7 + 10
		l += m % 7 + 11
		m += n % 7 + 12
		n += a % 7 + 13
		steps += 1
	}
	return a * 1 + b * 2 + c * 3 + d * 4 + e * 5 + f * 6 + g * 7 + h * 8 + i * 9 + j * 10 + k * 11 + l * 12 + m * 13 + n * 14
}
Console.write_line("\\{walk(1)} \\{walk(5)}")
`,
		"locals_loop_condition",
		"5928 6392\n",
		{ audit: true, js: true },
	);
});
