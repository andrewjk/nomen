import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import { parse_program } from "./parse_with_imports";

// Globals are set from the top of the file down, and a function may be called
// while they are. One it uses must be set by then: it would read zeros, or an
// array through a null pointer.

const errors = (source: string) =>
	parse_program(`import System\n\n${source}\n\npub func main = () {\n}\n`).errors;

describe("a global used before it is set", () => {
	test.each([
		[
			"array",
			`var first = early()
const xs = Array.with(1, 5)
func early = (out int) {
	return xs.at(0)
}`,
		],
		[
			"list through helper",
			`var first = early()
var List<int> xs = List<int>()
func early = (out int) {
	return helper()
}
func helper = (out int) {
	return xs.length
}`,
		],
		[
			"method",
			`struct P {
	var int k
	func go = (self, out int) {
		return self.k + later
	}
}
var p = P(1)
var first = p.go()
var int later = one()
func one = (out int) {
	return 1
}`,
		],
		[
			"init",
			`struct P {
	var int k
	func #init = (ref self) {
		self.k = later
	}
}
var p = P()
var int later = one()
func one = (out int) {
	return 1
}`,
		],
		[
			"passed",
			`func apply = (func (out int) f, out int) {
	return f()
}
func early = (out int) {
	return later
}
var first = apply(early)
var int later = apply(() => 3)`,
		],
		[
			"lambda passed",
			`func apply = (func (out int) f, out int) {
	return f()
}
var first = apply(() => early())
var int later = apply(() => 3)
func early = (out int) {
	return later
}`,
		],
		[
			"held function",
			`const f = early
var first = f()
var int later = one()
func one = (out int) {
	return 1
}
func early = (out int) {
	return later
}`,
		],
		[
			"to_string",
			`struct P {
	var int k
	func to_string = (self, out string) {
		return "\\{later}"
	}
}
var p = P(1)
Console.write("\\{p}")
var int later = one()
func one = (out int) {
	return 1
}`,
		],
		[
			"destroy",
			`struct P {
	var int k
	func #destroy = (ref self) {
		Console.write("\\{later}")
	}
}
func make = () {
	const p = P(1)
}
make()
var int later = one()
func one = (out int) {
	return 1
}`,
		],
		[
			"write",
			`func bump = () {
	later += 1
}
bump()
var int later = one()
func one = (out int) {
	return 1
}`,
		],
		[
			"sort lambda",
			`var List<int> ys = List<int>()
ys.sort_by((a, b) => a * later - b)
var int later = one()
func one = (out int) {
	return 1
}`,
		],
		[
			"string var",
			`var first = early()
var string name = "x"
func early = (out int) {
	return name.length
}`,
		],
		[
			"direct",
			`var a = b + 1
var int b = one()
func one = (out int) {
	return 1
}`,
		],
		[
			"own",
			`var int b = b + one()
func one = (out int) {
	return 1
}`,
		],
	])("%s", (_, source) => {
		expect(errors(source).map((e) => e.code)).toContain("global_used_before_set");
	});

	test("the message says what to move", () => {
		const through_call = "var a = early()\nvar int b = one()\n";
		const functions =
			"func one = (out int) {\n\treturn 1\n}\nfunc early = (out int) {\n\treturn b\n}";
		expect(errors(through_call + functions).map((e) => e.message)).toEqual([
			"'early' uses 'b', which isn't set yet when this runs --> move the declaration of 'b' above it",
		]);
		expect(errors(`var a = b + 1\nvar int b = one()\n${functions}`).map((e) => e.message)).toEqual([
			"'b' isn't set yet here --> move the declaration of 'b' above it",
		]);
	});
});

describe("a global that is set in time", () => {
	test.each([
		[
			"held, not called",
			`const f = early
var int later = one()
func one = (out int) {
	return 1
}
func early = (out int) {
	return later
}`,
		],
		[
			"ready ones",
			`var first = early()
const A = 2 * 5
const B = A + 1
const NM = "hi"
var int n = 4
const NUMS = [1, 2]
func early = (out int) {
	Console.write(NM)
	return B + n + NUMS.at(0)
}`,
		],
		[
			"in order",
			`var int later = one()
func one = (out int) {
	return 1
}
var first = early()
func early = (out int) {
	return later
}`,
		],
		[
			"local of the same name",
			`var first = early()
var int later = one()
func one = (out int) {
	return 1
}
func early = (out int) {
	const later = 3
	return later
}`,
		],
		[
			"direct ready",
			`var a = B + 1
const B = 4`,
		],
	])("%s", (_, source) => {
		expect(errors(source)).toEqual([]);
	});

	const batch = output_batch("global_order");

	batch.test(
		"constants are set before anything runs",
		`import System
enum Color {
	case red
	case blue
}
const F0 = B + 1
var first = early()
const COL = Color.blue
const NM = "hello"
const F = 1.5 * 2.0
const NUMS = [1, 2]
var int n = 4
const B = A * 2
const A = 5
func early = (out int) {
	Console.write("\\{COL == Color.blue} \\{NM} \\{F} \\{NUMS.at(1)} \\{n} \\{B} ")
	return 1
}
pub func main = () {
	Console.write("\\{first} \\{F0}")
}`,
		"global_order_constants",
		"true hello 3.0 2 4 10 1 11",
		// (File-scope globals.)
		{ js: true, raw: true, alone: true },
	);

	batch.test(
		"a fixed array without a value starts at zero",
		`import System

type Ix = int: self >= 0 && self < 4
struct P {
	var int a
	var int b
}
var int[2] zs
var int[2] ys
var bool[3] bs
var float[2] fs
var uint8[4] us
var P[2] ps
var string[2] ss
var int?[2] os
var Ix[2] xs

func bump = () {
	zs.set(1, zs.at(1) + 5)
	bs.set(2, true)
	ps.set(1, P(3, 4))
	ss.set(1, "a\\{zs.at(1)}")
	os.set(1, 7)
}
func show = () {
	Console.write("\\{zs.at(0)} \\{zs.at(1)} \\{ys.at(1)} \\{bs.at(1)} \\{bs.at(2)} \\{fs.at(1)} \\{us.at(3)} ")
	Console.write("\\{ps.at(0).a} \\{ps.at(1).b} [\\{ss.at(0)}] \\{ss.at(1)} \\{os.at(0) ?? 9} \\{os.at(1) ?? 9} \\{xs.at(1)} ")
}
pub func main = () {
	bump()
	bump()
	show()
	Console.write("\\{zs.length}")
	for s of ss {
		Console.write("\\{s}")
	}
}`,
		"global_order_zeroed_arrays",
		"0 10 0 false true 0.0 0 0 4 [] a10 9 7 0 2a10",
		{ js: true, raw: true, alone: true },
	);
});
