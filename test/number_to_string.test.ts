import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

const batch = output_batch("number_to_string");

// The sized integer, char and bool `to_string`s are plain Nomen over
// `int.to_string` (they used to be snprintf in raw C and asm, where `uint`
// printed its top half as negative).
describe("number to_string", () => {
	batch.test(
		"every sized type prints its value",
		`
const a = 5 as int8
const b = -300 as int16
const c = -70000 as int32
const d = -5000000000 as int64
const e = 18446744073709551615 as uint
const f = 200 as uint8
const g = 65535 as uint16
const h = 4294967295 as uint32
const i = 18446744073709551615 as uint64
const j = 'x'
const k = true
Console.write_line(a.to_string() + " " + b.to_string() + " " + c.to_string() + " " + d.to_string() + " " + e.to_string())
Console.write_line(f.to_string() + " " + g.to_string() + " " + h.to_string() + " " + i.to_string() + " " + j.to_string() + " " + k.to_string() + " " + false.to_string())
const m = -128 as int8
const n = 9223372036854775808 as uint64
const o = 9223372036854775807 as uint
Console.write(m.to_string() + " " + n.to_string() + " " + o.to_string() + " " + (0 as uint).to_string() + " " + (10 as uint64).to_string())
`,
		"number_to_string_types",
		`5 -300 -70000 -5000000000 18446744073709551615
200 65535 4294967295 18446744073709551615 x true false
-128 9223372036854775808 9223372036854775807 0 10`,
		{ js: true },
	);

	// All 64 bits: C's `atoi` would wrap at 32.
	batch.test(
		"int.parse reads the whole 64-bit range",
		`
Console.write(int.parse("3000000000").to_string() + " " + int.parse("-9223372036854775808").to_string())
`,
		"int_parse_64_bit",
		"3000000000 -9223372036854775808",
		{ js: true },
	);

	// The native backends parse in Nomen, by the C function's rules: a number
	// out of range gives the nearest end of it.
	batch.test(
		"parse_int and int.parse agree up to and past the ends of the range",
		`
const texts = "3000000000|-9000000000|9223372036854775807|9223372036854775808|-9223372036854775807|-9223372036854775808|-9223372036854775809|99999999999999999999|922337203685477580|007|--3|- 5|-|-0".split("|")
for t of texts {
	const a = parse_int(t)
	Console.write("\\{a} ")
	if a != int.parse(t) {
		Console.write("differs ")
	}
}
`,
		"parse_int_range",
		"3000000000 -9000000000 9223372036854775807 9223372036854775807 -9223372036854775807 -9223372036854775808 -9223372036854775808 9223372036854775807 922337203685477580 7 0 0 0 0 ",
	);

	// atoll's rules on every backend: leading whitespace and a sign, stop at
	// the first non-digit, no digits gives 0.
	batch.test(
		"int.parse skips leading whitespace and stops at a non-digit",
		`
const a = int.parse("  42")
const b = int.parse("-17x")
const c = int.parse("+5 apples")
const d = int.parse("abc")
const e = int.parse("")
Console.write("\\{a} \\{b} \\{c} \\{d} \\{e}\\n")
`,
		"int_parse_lenient",
		"42 -17 5 0 0\n",
		{ js: true },
	);
});
