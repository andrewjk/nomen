import { describe, expect, test } from "vite-plus/test";

import { output_batch } from "./output_batch";
import parse_with_imports from "./parse_with_imports";

const batch = output_batch("sorted_map");

function messages(body: string): string[] {
	return parse_with_imports(body).errors.map((e) => e.message);
}

describe("SortedMap", () => {
	batch.test(
		"entries in key order",
		`
var m = SortedMap(["pear", 3], ["apple", 7], ["pear", 4])
m.set("fig", 1)
m.set("fig", 2)
m.add("fig", 10)
m.add("kiwi", 5)
for [name, count] of m {
	Console.write("\\{name}=\\{count} ")
}
Console.write("\\{m.length} \\{m.get_or("fig", 0)} \\{m.get_or("plum", -1)} \\{m.has("kiwi")} \\{m.has("k")}; ")
m.remove("pear")
m.remove("plum")
var keys = m.keys()
const values = m.values()
for i of 0..keys.length {
	Console.write("\\{keys.at(i)}\\{values.at_or(i, 0)} ")
}
const copied = m.copy()
m.clear()
for [k, _] of m {
	Console.write("never \\{k}")
}
m.set("z", 1)
Console.write("\\{m.length} \\{copied.length} \\{copied.get_or_panic("apple")}")
`,
		"sorted_map_order",
		"apple=7 fig=12 kiwi=5 pear=4 4 12 -1 true false; apple7 fig12 kiwi5 1 3 7",
		{ js: true },
	);

	batch.test(
		"the first, last and nearest keys",
		`
var m = SortedMap<int, string>()
Console.write("\\{m.first_key() ?? -1} \\{m.last_key() ?? -1} \\{m.key_from(0) ?? -1} \\{m.key_before(0) ?? -1};")
for i of 1..6 {
	m.set(i * 10, "v\\{i}")
}
Console.write(" \\{m.first_key() ?? -1} \\{m.last_key() ?? -1};")
Console.write(" \\{m.key_from(20) ?? -1} \\{m.key_from(21) ?? -1} \\{m.key_from(51) ?? -1};")
Console.write(" \\{m.key_after(20) ?? -1} \\{m.key_after(5) ?? -1} \\{m.key_after(50) ?? -1};")
Console.write(" \\{m.key_up_to(20) ?? -1} \\{m.key_up_to(29) ?? -1} \\{m.key_up_to(9) ?? -1};")
Console.write(" \\{m.key_before(20) ?? -1} \\{m.key_before(99) ?? -1} \\{m.key_before(10) ?? -1};")
var at = m.key_from(15)
while at != null && at < 45 {
	Console.write(" \\{m.get_or(at, "")}")
	at = m.key_after(at)
}
`,
		"sorted_map_nearest",
		"-1 -1 -1 -1; 10 50; 20 30 -1; 30 10 -1; 20 20 -1; 10 50 -1; v2 v3 v4",
		{ js: true },
	);

	batch.test(
		"random operations match a map and a sort",
		`
var m = SortedMap<int, int>()
var plain = Map<int, int>()
var seed = 7
var bad = 0
for step of 0..6000 {
	seed = (seed * 1103515245 + 12345) & 0x7fffffff
	const key = (seed >> 8) % 300
	// Mostly adds for a while, then mostly removes.
	var limit = 7
	if (step / 1000) % 2 == 1 {
		limit = 3
	}
	if (seed >> 20) % 10 < limit {
		m.set(key, step)
		plain.set(key, step)
	} else {
		m.remove(key)
		plain.remove(key)
	}
	if m.length != plain.length || m.has(key) != plain.has(key) {
		bad += 1
	}
	if step % 100 == 0 {
		var want = plain.keys()
		want.sort()
		var i = 0
		for [k, v] of m; i += 1 {
			if k != want.at_or(i, -1) || v != plain.get_or(k, -1) {
				bad += 1
			}
		}
		if i != want.length {
			bad += 1
		}
		// The key after each, and before it, walks the same list.
		for n of 0..want.length {
			const here = want.at(n)
			if (m.key_after(here) ?? -1) != want.at_or(n + 1, -1) || (m.key_before(here) ?? -1) != want.at_or(n - 1, -1) {
				bad += 1
			}
		}
	}
}
Console.write("\\{bad}")
`,
		"sorted_map_random",
		"0",
		{ js: true },
	);

	batch.test(
		"keys added in order stay balanced",
		`
// A tree that didn't balance would take 5,000,000,000 steps here.
var m = SortedMap<int, int>()
for i of 0..100000 {
	m.set(i, i)
}
var sum = 0
for [_, v] of m {
	sum += v
}
for i of 0..99999 {
	m.remove(i)
}
Console.write("\\{sum} \\{m.length} \\{m.first_key() ?? -1}")
`,
		"sorted_map_balance",
		"4999950000 1 99999",
	);

	batch.test(
		"struct keys, and values that own memory",
		`
mv struct Version {
	mv string label
	var int major
	func #op_cmp = (self, Version other, out int) {
		return self.major - other.major
	}
}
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
var people = SortedMap<Version, Person>()
for i of 0..8 {
	people.set(Version("v\\{i}", (i * 3) % 5), Person("p\\{i}", List<int>()))
}
people.remove(Version("", 1))
for [k, p] of people {
	Console.write("\\{k.label}\\{p.name} ")
}
ref found = people.get_or_panic(Version("", 4))
found.scores.push(1)
Console.write("\\{people.get_or_panic(Version("", 4)).scores.length} \\{people.first_key()?.label ?? "-"} ")
const copied = people.copy()
var labels = copied.keys()
Console.write("\\{labels.length} ")

var groups = SortedMap<string, List<int>>()
for i of 0..9 {
	ref g = groups.get_or_insert("g\\{i % 3}", () => List<int>())
	g.push(i)
}
for [k, g] of groups {
	Console.write("\\{k}:\\{g.length} ")
}
var shapes = SortedMap<int, Shape>()
shapes.set(2, Sq(3))
shapes.set(1, Sq(2))
shapes.set(2, Sq(5))
shapes.remove(1)
for [k, s] of shapes {
	Console.write("\\{k}/\\{s.area()} ")
}
var boxes = SortedMap<int, Box<int>>()
for i of 0..5 {
	boxes.set(i, Box<int>(i))
}
boxes.remove(4)
boxes.remove(0)
Console.write("\\{boxes.length} ")
var maybe = SortedMap<char, int?>()
maybe.set('b', null)
maybe.set('a', 1)
Console.write("\\{maybe.length}")
`,
		"sorted_map_owning",
		"v0p5 v4p4 v1p6 v3p3 1 v0 4 g0:3 g1:3 g2:3 2/25 3 2",
		{ js: true },
	);

	batch.test(
		"a borrowed value changes in place",
		`
var m = SortedMap<string, int>()
for i of 0..5 {
	ref n = m.get_or_insert("babcb".substring(i, i + 1), () => 0)
	n += 1
}
ref c = m.get_or_panic("c")
c = 40
var words = SortedMap<int, string>()
words.set(1, "one")
ref w = words.get_or_panic(1)
w = "\\{w}!"
Console.write("\\{m.get_or("a", 0)} \\{m.get_or("b", 0)} \\{m.get_or("c", 0)} \\{words.get_or(1, "")}")
`,
		"sorted_map_borrow",
		"1 3 40 one!",
		{ js: true },
	);

	test("the key must be ordered", () => {
		const input = `struct P {\n\tvar int x\n}\nvar m = SortedMap<P, int>()`;
		expect(messages(input)).toEqual([
			"SortedMap compares 'P' with '<', which 'P' doesn't define — use a number, char, string or a struct that declares '#op_cmp'",
		]);
	});

	test("a map can't change while a loop goes over it", () => {
		const found = messages(`var m = SortedMap<int, int>()\nfor [k, v] of m {\n\tm.remove(k)\n}`);
		expect(found.length).toBeGreaterThan(0);
	});
});
