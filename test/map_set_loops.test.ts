import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("map_set_loops");

// `for [key, value] of map` and `for x of set`, and the lists `keys`, `values` and
// `to_list` copy out. A loop binds each entry in place; the order is the table's own, so
// no test depends on it.
describe("Loops over Map and Set", () => {
	batch.test(
		"a map binds each key and value",
		`
var m = Map<string, int>()
for [k, v] of m {
	Console.write("never \\{k}\\{v}")
}
for i of 0..50 {
	m.set("k\\{i}", i)
}
m.remove("k3")
var n = 0
var sum = 0
var bad = 0
for [k, v] of m; n += 1 {
	if k != "k\\{v}" {
		bad += 1
		continue
	}
	sum += v
}
for [_, v] of m {
	if v >= 0 {
		sum += 1
		break
	}
}
var keys = 0
for [k, _] of m {
	keys += k.length
}
Console.write("\\{n} \\{sum} \\{bad} \\{keys}")
`,
		"map_loop",
		`49 1223 0 138`,
		{ js: true },
	);

	batch.test(
		"a set binds each value",
		`
var s = Set<string>()
for x of s {
	Console.write("never \\{x}")
}
for i of 0..30 {
	s.add("v\\{i % 10}")
}
s.remove("v0")
var total = 0
for x of s {
	total += x.length
}
var nums = Set<uint8>()
nums.add(250)
nums.add(5)
var sum = 0
for x of nums {
	sum += x as int
}
Console.write("\\{total} \\{sum}")
`,
		"set_loop",
		`18 255`,
		{ js: true },
	);

	batch.test(
		"a field, a call result and nested loops",
		`
mv struct Holder {
	mv Map<string, int> ages
	mv Set<int> ids
	pub func total = (self, out int) {
		var t = 0
		for [_, v] of self.ages {
			t += v
		}
		for id of self.ids {
			t += id * 100
		}
		return t
	}
}
func make = (int n, mv out Map<int, string>) {
	var m = Map<int, string>()
	for i of 0..n {
		m.set(i, "v\\{i}")
	}
	return m
}
var ages = Map<string, int>()
ages.set("a", 1)
ages.set("b", 2)
var ids = Set<int>()
ids.add(3)
const h = Holder(mv ages, mv ids)
var t = 0
for [k, v] of make(5) {
	t += k + v.length
}
var pairs = 0
for [a, _] of h.ages {
	for [b, _] of h.ages {
		if a != b {
			pairs += 1
		}
	}
}
Console.write("\\{h.total()} \\{t} \\{pairs}")
`,
		"map_loop_places",
		`303 20 2`,
		{ js: true },
	);

	batch.test(
		"owning, boxed, trait and nullable values",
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
	mv List<int> scores
}
var people = Map<int, Person>()
for i of 0..3 {
	var scores = List<int>()
	scores.push(i)
	scores.push(i * 10)
	people.set(i, Person("p\\{i}", mv scores))
}
var t = 0
for [id, p] of people {
	for s of p.scores {
		t += s + id * p.name.length
	}
}
var boxes = Map<string, Box<Person>>()
boxes.set("x", Box<Person>(Person("boxed", List<int>())))
for [k, b] of boxes {
	Console.write("\\{k}\\{b.name} ")
}
var shapes = Map<string, Shape>()
shapes.set("sq", Sq(4))
for [k, s] of shapes {
	Console.write("\\{k}\\{s.area()} ")
}
var maybe = Map<int, int?>()
maybe.set(1, null)
for [k, v] of maybe {
	Console.write("\\{k}\\{v ?? -1} ")
}
Console.write("\\{t}")
`,
		"map_loop_values",
		`xboxed sq16 1-1 45`,
		{ js: true },
	);

	batch.test(
		"a pattern over a list destructures each element",
		`
struct Point {
	var int x
	var int y
}
var l = List<Point>()
l.push(Point(1, 2))
l.push(Point(3, 4))
for [x, y] of l {
	Console.write("\\{x}\\{y} ")
}
for [n, b] of [[10, true], [20, false]] {
	Console.write("\\{n}\\{b} ")
}
`,
		"for_pattern_list",
		`12 34 10true 20false `,
		{ js: true },
	);

	test("a map needs a pair of names", () => {
		const errors = parse_with_imports(`
var m = Map<string, int>()
var s = Set<int>()
for k of m {
	Console.write("\\{k}")
}
`).errors;
		expect(errors.map((e) => e.code)).toEqual(["map_loop_needs_pair"]);
		expect(errors[0].message).toContain("for [key, value] of");
	});

	test("a map or set has no ref loop", () => {
		const errors = parse_with_imports(`
var m = Map<string, int>()
var s = Set<int>()
for ref x of s {
}
`).errors;
		expect(errors.map((e) => e.code)).toEqual(["ref_iteration_not_available"]);
	});

	test("a pattern has no ref form", () => {
		const errors = parse_with_imports(`
var m = Map<string, int>()
var s = Set<int>()
for ref [k, v] of m {
}
`).errors;
		expect(errors.map((e) => e.code)).toEqual(["ref_pattern_not_supported"]);
	});

	test("the body can't change what it loops over", () => {
		const errors = parse_with_imports(`
var m = Map<string, int>()
var s = Set<int>()
for [k, v] of m {
	m.set("b", v)
}
for x of s {
	s.remove(x)
}
`).errors;
		expect(errors.map((e) => e.code)).toEqual([
			"mutated_while_iterating",
			"mutated_while_iterating",
		]);
		expect(errors[0].message).toContain("m.keys()");
	});

	test("a key can't be assigned", () => {
		const errors = parse_with_imports(`
var m = Map<string, int>()
var s = Set<int>()
for [k, _] of m {
	k = "z"
}
`).errors;
		expect(errors.map((e) => e.code)).toEqual(["assign_to_const"]);
	});
});

describe("Lists from Map and Set", () => {
	batch.test(
		"keys, values and to_list",
		`
var m = Map<string, int>()
for i of 0..30 {
	m.set("k\\{i}", 30 - i)
}
m.remove("k5")
var ks = m.keys()
ks.sort()
var vs = m.values()
vs.sort()
Console.write("\\{ks.length} \\{ks.at_or(0, "")} \\{ks.at_or(28, "")} \\{vs.length} \\{vs.at_or(0, 0)} \\{vs.at_or(28, 0)}\\n")
const ks2 = m.keys()
const vs2 = m.values()
var bad = 0
for i of 0..ks2.length {
	if m.get_or(ks2.at(i), -1) != vs2.at_or(i, -2) {
		bad += 1
	}
}
for k of m.keys() {
	m.remove(k)
}
var s = Set<int>()
s.add(3)
s.add(1)
var l = s.to_list()
l.sort()
l.push(7)
const none = Set<string>().to_list()
Console.write("\\{bad} \\{m.length} \\{l.at_or(0, 0)} \\{l.at_or(1, 0)} \\{l.at_or(2, 0)} \\{s.length} \\{none.length}")
`,
		"map_set_lists",
		`29 k0 k9 29 1 30
0 0 1 3 7 2 0`,
		{ js: true },
	);

	test("values() rejects an element that can't be copied", () => {
		const errors = parse_with_imports(`
trait Shape {
	func area = (self, out int)
}
var m = Map<string, Shape>()
const keys = m.keys()
Console.write("\\{keys.length}")
const values = m.values()
`).errors;
		expect(errors.map((e) => e.code)).toEqual(["copy_shares_stored_instances"]);
	});
});

batch.test(
	"a loop's string value isn't taken for another map's box value",
	`
mv struct Part {
	var int size
}

var parts = Map<int, Box<Part>>()
parts.set(1, mv Box<Part>(Part(3)))
var names = Map<int, string>()
names.set(0, "zero")
names.set(1, "one")
names.set(2, "")
var empty = 0
var total = 0
for [key, value] of names {
	if key < 0 || value.length == 0 { empty += 1 }
	total += value.length
}
Console.write("\\{empty} \\{total} \\{parts.length}")
`,
	"map_loop_value_name",
	"1 7 1",
);
