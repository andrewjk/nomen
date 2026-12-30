import { expect, describe, test } from "vite-plus/test";

import parse from "../src/parse";
import { output_batch } from "./output_batch";
import test_error from "./test_error";

const batch = output_batch("variadic");

// BUILD
describe("variadic build", () => {
	batch.test(
		"variadic int params - sum",
		`
func sum = (...int nums, out int) {
  var total = 0
  var i = 0
  while i < nums.length {
    total = total + nums.at(i)
    i = i + 1
  }
  return total
}
Console.write("\\{sum(1, 2, 3)}")
`,
		"variadic_sum",
		"6",
	);

	batch.test(
		"variadic with zero args",
		`
func count = (...int nums, out int) => nums.length
Console.write("\\{count()}")
`,
		"variadic_zero_args",
		"0",
	);

	batch.test(
		"variadic with single arg",
		`
func first = (...int nums, out int) {
  if nums.length > 0 {
    return nums.first()
  }
  return 0
}
Console.write("\\{first(42)}")
`,
		"variadic_single_arg",
		"42",
	);

	batch.test(
		"variadic mixed with fixed params",
		`
func add_to = (int base, ...int nums, out int) {
  var total = base
  var i = 0
  while i < nums.length {
    total = total + nums.at(i)
    i = i + 1
  }
  return total
}
Console.write("\\{add_to(10, 1, 2, 3)}")
`,
		"variadic_mixed",
		"16",
	);

	batch.test(
		"variadic string params",
		`
func count_strings = (...string items, out int) => items.length
var n = count_strings("a", "b", "c")
Console.write("\\{n}")
`,
		"variadic_strings",
		"3",
	);
});

// ERRORS
describe("variadic errors", () => {
	test("variadic not last param", () => {
		const input = `
func bad = (...int nums, int x) {}
`;
		const expected = Array(
			test_error(input, "Variadic parameter must be the last parameter", 2, 13),
		);
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});

	test("variadic with default value", () => {
		const input = `
func bad = (...int nums = Array(1)) {}
`;
		const expected = Array(
			test_error(input, "Variadic parameter cannot have a default value", 2, 13),
		);
		const parsed = parse(input);
		expect(parsed.errors).toEqual(expected);
	});
});

batch.test(
	"string arguments stay the caller's",
	`
import System
func join = (...string parts, out string) {
	var r = ""
	for p of parts { r += p + "/" }
	return r
}
func at = (string dir, out string) {
	const name = "n".to_string() + "m"
	const x = join(dir, name)
	return x + name + join(name, "lit", dir.to_string())
}
pub func main = () {
	const d = "d".to_string() + "e"
	Console.write(at(d))
	Console.write(join(d, d))
	Console.write(join())
}
`,
	"variadic_strings_borrowed",
	"de/nm/nmnm/lit/de/de/de/",
	{ js: true, raw: true },
);

// An `if`, `match` or `switch` as an element: C has no statement inside an
// initializer, and a struct that a branch makes needs an owner.
describe("branches as elements", () => {
	batch.test(
		"of a pack or an array literal",
		`
func total = (...int items, out int) {
	var sum = 0
	for item of items {
		sum += item
	}
	return sum
}

func joined = (...string items, out string) {
	var made = ""
	for item of items {
		made += item + ","
	}
	return made
}

func level = (int n, out int) => n * 10


mv struct Named {
	mv string name
}

func names = (...Named items, out string) {
	var made = ""
	for item of items {
		made += item.name + ";"
	}
	return made
}

func more = (int n) {
	const text = "own \\{n}"
	const flags = [n > 2, if n > 5 -> true else -> false]
	Console.write_line("\\{flags.at(0)} \\{flags.at(1)}")
	const words = [if n > 2 -> "w\\{n}" else -> text, "x"]
	Console.write_line("\\{words.at(0)} \\{words.at(1)}")
	const picked = if n > 2 -> [1, if n > 2 -> 2 else -> 3] else -> [4, 5]
	Console.write_line("\\{picked.at(1)}")
	while total(if n > 5 -> 1 else -> 0, n) == 0 {
		break
	}
	if total(n, if n > 5 -> 1 else -> 0) == 3 {
		Console.write_line("three")
	}
}

const n = 3
const text = "t\\{n}"
Console.write_line("\\{total(if n > 2 -> 1 else -> 0)}")
Console.write_line("\\{total(5, (if n > 5 -> 1 else -> level(n)), 7)}")
Console.write_line(joined("a", if n > 2 -> "b\\{n}" else -> text, text))
const m = [if n > 2 -> 4 else -> 5, 6]
Console.write_line("\\{m.at(0)} \\{m.at(1)}")
const k = match n {
	case 3 -> 1
	case _ -> 2
}
Console.write_line("\\{total(k, match n {
	case 3 -> 30
	case _ -> 0
})}")
more(n)
Console.write_line(names(Named("p"), if n > 2 -> Named("q\\{n}") else -> Named("r")))
`,
		"variadic_branch_elements",
		"1\n42\na,b3,t3,\n4 6\n31\ntrue false\nw3 x\n2\nthree\np;q3;\n",
		{ audit: true, js: true },
	);

	batch.test(
		"that make structs, borrowed or handed over",
		`
mv struct Named {
	mv string name
}
struct Spot {
	var int x
	var int y
}
func names = (...Named items, out string) {
	var made = ""
	for item of items {
		made += item.name + ";"
	}
	return made
}
func kept = (mv ...Named items, out int) => items.length
func far = (...Spot items, out int) {
	var sum = 0
	for item of items {
		sum += item.x * item.y
	}
	return sum
}

const n = 3
Console.write_line(names(Named("t\\{n}")))
Console.write_line(names(Named("p"), if n > 2 -> Named("q\\{n}") else -> Named("r")))
Console.write_line(names(if n > 5 -> Named("q\\{n}") else -> Named("r"), Named("s\\{n}")))
Console.write_line("\\{far(Spot(1, 2), if n > 2 -> Spot(3, 4) else -> Spot(5, 6))}")
Console.write_line("\\{kept(Named("p"), if n > 2 -> Named("q\\{n}") else -> Named("r"))}")
`,
		"variadic_branch_structs",
		"t3;\np;q3;\nr;s3;\n14\n2\n",
		{ audit: true, js: true },
	);
});
