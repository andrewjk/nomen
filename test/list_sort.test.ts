import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("list_sort");

// `List`: sort, sort_by, reverse, insert, index_of and clear. Every test runs under the
// leak audit, so an element freed twice or lost while it moves fails it.
describe("List sorting", () => {
	batch.test(
		"sort orders lists of every size around the run length",
		`
var bad = 0
for n of [0, 1, 2, 7, 8, 9, 15, 16, 17, 33, 1000] {
	var l = List<int>()
	var sum = 0
	var x = n
	for i of 0..n {
		x = (x * 1103515245 + 12345) % 2147483648
		l.push(x % 97 - 48)
		sum += x % 97 - 48
	}
	l.sort()
	var after = 0
	for i of 0..l.length {
		after += l.at(i)
		if i > 0 && l.at_or(i - 1, 0) > l.at(i) {
			bad += 1
		}
	}
	if l.length != n || after != sum {
		bad += 1
	}
}
Console.write("\\{bad}")
`,
		"list_sort_sizes",
		`0`,
		{ js: true },
	);

	batch.test(
		"sort, reverse and sort_by on strings",
		`
var l = List<string>()
for i of 0..40 {
	l.push("n\\{(i * 17) % 40}")
}
l.sort()
Console.write("\\{l.at_or(0, "")} \\{l.at_or(1, "")} \\{l.at_or(2, "")} \\{l.at_or(39, "")} \\{l.length}\\n")
l.reverse()
Console.write("\\{l.at_or(0, "")} \\{l.at_or(39, "")}\\n")
l.sort_by((a, b) => a.length < b.length)
Console.write("\\{l.at_or(0, "")} \\{l.at_or(9, "")} \\{l.at_or(10, "")} \\{l.index_of("n7") < 10}")
`,
		"list_sort_strings",
		`n0 n1 n10 n9 40
n9 n0
n9 n0 n39 true`,
		{ js: true },
	);

	batch.test(
		"an owning struct sorts by #op_cmp and by a closure",
		`
mv struct Person {
	mv string name
	var int age
	pub func #op_cmp = (self, Person other, out int) {
		return self.age - other.age
	}
}
var l = List<Person>()
for i of 0..20 {
	l.push(Person("p\\{i}", (i * 7) % 5))
}
l.sort()
for p of l {
	Console.write("\\{p.age}\\{p.name} ")
}
l.sort_by((a, b) => a.name.length < b.name.length)
Console.write("\\n\\{l.at_or_panic(0).name} \\{l.at_or_panic(9).name.length} \\{l.at_or_panic(10).name.length}")
`,
		"list_sort_owning",
		`0p0 0p5 0p10 0p15 1p3 1p8 1p13 1p18 2p1 2p6 2p11 2p16 3p4 3p9 3p14 3p19 4p2 4p7 4p12 4p17 
p0 2 3`,
		{ js: true },
	);

	batch.test(
		"narrow ints, float32 and char",
		`
func show = (List<uint8> l) {
	for x of l {
		Console.write("\\{x} ")
	}
}
var l = List<uint8>()
for i of 0..12 {
	l.push(((i * 91) % 256) as uint8)
}
l.sort()
show(l)
var s = List<int16>()
s.push(5)
s.push(-300)
s.push(7)
s.sort()
Console.write("| \\{s.at_or(0, 0)} \\{s.at_or(2, 0)} ")
var f = List<float32>()
f.push(2.5)
f.push(-1.5)
f.sort()
Console.write("| \\{f.at_or(0, 0.0)} ")
var c = List<char>()
c.push('z')
c.push('a')
c.sort()
Console.write("| \\{c.at_or(0, '?')}")
`,
		"list_sort_narrow",
		`0 17 34 51 91 108 125 142 182 199 216 233 | -300 7 | -1.5 | a`,
		{ js: true },
	);

	batch.test(
		"sorted and reversed input",
		`
var l = List<int>()
for i of 0..100 {
	l.push(i)
}
l.sort()
Console.write("\\{l.at_or(0, -1)} \\{l.at_or(50, -1)} \\{l.at_or(99, -1)} ")
l.sort_by((a, b) => a > b)
Console.write("\\{l.at_or(0, -1)} \\{l.at_or(99, -1)} ")
l.sort()
Console.write("\\{l.at_or(0, -1)} \\{l.at_or(99, -1)}")
`,
		"list_sort_presorted",
		`0 50 99 99 0 0 99`,
		{ js: true },
	);

	batch.test(
		"sort_by keeps equal elements in order",
		`
struct Pair {
	var int key
	var int seq
}
var l = List<Pair>()
for i of 0..200 {
	l.push(Pair((i * 13) % 7, i))
}
l.sort_by((a, b) => a.key < b.key)
var bad = 0
for i of 1..l.length {
	const a = l.at_or_panic(i - 1)
	const b = l.at_or_panic(i)
	if a.key > b.key || (a.key == b.key && a.seq > b.seq) {
		bad += 1
	}
}
Console.write("\\{bad} \\{l.length}")
`,
		"list_sort_stable",
		`0 200`,
		{ js: true },
	);

	batch.test(
		"boxes and trait objects sort by a closure",
		`
trait Shape {
	func area = (self, out int)
}
mv struct Sq: Shape {
	var int side
	pub func area = (self, out int) {
		return self.side * self.side
	}
}
mv struct Person {
	mv string name
	var int age
}
var l = List<Box<Person>>()
for i of 0..11 {
	l.push(Box<Person>(Person("b\\{i}", (i * 4) % 11)))
}
l.sort_by((a, b) => a.age < b.age)
for p of l {
	Console.write("\\{p.name} ")
}
l.reverse()
var shapes = List<Shape>()
for i of 0..9 {
	shapes.push(Sq((i * 5) % 9))
}
shapes.sort_by((a, b) => a.area() > b.area())
Console.write("\\{l.at_or_panic(0).name} \\{shapes.at_or_panic(0).area()} \\{shapes.at_or_panic(8).area()}")
`,
		"list_sort_boxes",
		`b0 b3 b6 b9 b1 b4 b7 b10 b2 b5 b8 b8 64 0`,
		{ js: true },
	);

	batch.test(
		"a closure over a nullable element sees the nullable",
		`
var l = List<int?>()
l.push(9)
l.push(null)
l.push(3)
l.sort_by((a, b) => (a ?? 5) < (b ?? 5))
for x of l {
	Console.write("\\{x ?? -1} ")
}
`,
		"list_sort_nullable",
		`3 -1 9 `,
		{ js: true },
	);

	test("an element without an order is an error", () => {
		const errors = parse_with_imports(`
struct Point {
	var int x
}
var l = List<Point>()
l.sort()
`).errors;
		expect(errors.map((e) => e.code)).toEqual(["elements_not_ordered"]);
		expect(errors[0].message).toContain("#op_cmp");
	});
});

describe("List editing", () => {
	batch.test(
		"insert, index_of, reverse and clear",
		`
var l = List<string>()
l.insert(0, "b")
l.insert(0, "a")
l.insert_or_panic(2, "d")
l.insert_or_panic(2, "c")
for s of l {
	Console.write("\\{s}")
}
Console.write(" \\{l.index_of("c")} \\{l.index_of("x")}")
l.reverse()
Console.write(" \\{l.at_or(0, "")}")
l.clear()
l.reverse()
l.sort()
Console.write(" \\{l.length}")
l.push("again")
Console.write(" \\{l.at_or(0, "")}")
`,
		"list_edits",
		`abcd 2 -1 d 0 again`,
		{ js: true },
	);

	test("insert needs a provable index", () => {
		const errors = parse_with_imports(`
func f = (ref List<int> l, int i) {
	l.insert(i, 1)
}
var l = List<int>()
f(ref l, 0)
`).errors;
		expect(errors.map((e) => e.code)).toEqual(["parameter_constraint_not_verified"]);
	});
});
