import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("numbers_basics");

// Number parsing that can fail, and the `Math` functions.
describe("parse_or_null", () => {
	batch.test(
		"int takes the whole text or gives null",
		`
for s of ["0", "42", "-7", "+9", "0007", "9223372036854775807", "-9223372036854775808"] {
	Console.write("\\{int.parse_or_null(s) ?? -1} ")
}
var rejected = 0
for s of ["", "-", "+", " 1", "1 ", "12x", "abc", "--1", "1.5", "1_000", "0x10", "9223372036854775808", "-9223372036854775809", "99999999999999999999"] {
	if int.parse_or_null(s) == null {
		rejected += 1
	}
}
Console.write("\\{rejected} \\{int.parse("abc")} \\{int.parse("12x")}")
`,
		"int_parse_or_null",
		`0 42 -7 9 7 9223372036854775807 -9223372036854775808 14 0 12`,
		{ js: true },
	);

	batch.test(
		"float takes the whole text or gives null",
		`
for s of ["0", "1.5", "-2.5e3", "+.5", "5.", "1e-999", "-0.0", "inf", "-inf", "nan", "0.1"] {
	Console.write("\\{float.parse_or_null(s) ?? -1.0} ")
}
var rejected = 0
for s of ["", ".", "-", "e5", " 1", "1 ", "1e", "1.5x", "0x10", "infinity", "1e999", "-1e999"] {
	if float.parse_or_null(s) == null {
		rejected += 1
	}
}
Console.write("\\{rejected} \\{float64.parse_or_null("2.5") ?? 0.0} \\{float.parse("x")}")
`,
		"float_parse_or_null",
		`0.0 1.5 -2500.0 0.5 5.0 0.0 -0.0 inf -inf nan 0.1 12 2.5 0.0`,
		{ js: true },
	);

	batch.test(
		"a function returns another's nullable number",
		`
func half = (int n, out float?) {
	if n == 0 {
		return null
	}
	return (n as float) / 2.0
}
func half_again = (int n, out float?) {
	return half(n)
}
func flag = (int n, out bool?) {
	if n == 0 {
		return null
	}
	return n > 5
}
func flag_again = (int n, out bool?) {
	return flag(n)
}
func small = (int8 n, out int8?) {
	if n == 0 {
		return null
	}
	return n
}
struct Q {
	var int n
	pub func read = (self, bool b, out uint8?) {
		Console.write("once ")
		if b {
			return self.n as uint8
		}
		return null
	}
	pub func again = (self, bool b, out uint8?) {
		return self.read(b)
	}
}
const q = Q(7)
Console.write("\\{half_again(5) ?? 9.0} \\{half_again(0) ?? 9.0} \\{flag_again(1) ?? true} \\{flag(1) ?? true} \\{flag_again(0) ?? true} \\{small(-5) ?? 1} \\{small(0) ?? 1}\\n")
Console.write("\\{q.again(true) ?? 1} \\{q.again(false) ?? 1}")
`,
		"nullable_number_forwarded",
		`2.5 9.0 false false true -5 1
once once 7 1`,
		{ js: true },
	);
});

describe("Math", () => {
	batch.test(
		"the functions agree on every backend",
		`
Console.write("\\{Math.abs(-5)} \\{Math.abs(-5.5)} \\{Math.min(2, 1)} \\{Math.max(2.5, 1.0)} \\{Math.clamp(12, 0, 10)} \\{Math.clamp(-0.5, 0.0, 1.0)} \\{Math.sign(-2.0)} \\{Math.sign(3)} \\{Math.sign(0)}\\n")
Console.write("\\{Math.round(2.5)} \\{Math.round(-2.5)} \\{Math.round(0.49999999999999994)} \\{Math.floor(-1.5)} \\{Math.ceil(-1.5)} \\{Math.trunc(-1.5)}\\n")
Console.write("\\{Math.pow(2.0, 0.5)} \\{Math.hypot(3.0, 4.0)} \\{Math.atan2(1.0, 1.0)} \\{Math.sqrt(2.0)} \\{Math.cbrt(27.0)} \\{Math.power(2, 10)} \\{Math.pi()} \\{Math.e()}\\n")
Console.write("\\{Math.log2(8.0)} \\{Math.log10(1000.0)} \\{Math.log(1.0)} \\{Math.exp(0.0)} \\{Math.sin(0.0)} \\{Math.cos(0.0)} \\{Math.tan(0.0)} \\{Math.asin(0.0)} \\{Math.acos(1.0)} \\{Math.atan(0.0)}\\n")
const nan = Math.sqrt(-1.0)
Console.write("\\{Math.is_nan(nan)} \\{Math.is_nan(1.0)} \\{Math.is_finite(1.0)} \\{Math.is_finite(1.0 / 0.0)} \\{Math.is_finite(nan)} \\{Math.min(nan, 2.0)} \\{Math.max(2.0, nan)}")
`,
		"math_functions",
		`5 5.5 1 2.5 10 0.0 -1 1 0
3.0 -3.0 0.0 -2.0 -1.0 -1.0
1.4142135623730951 5.0 0.7853981633974483 1.4142135623730951 3.0 1024 3.141592653589793 2.718281828459045
3.0 3.0 0.0 1.0 0.0 1.0 0.0 0.0 0.0 0.0
true false true false false 2.0 2.0`,
		{ js: true },
	);
});
