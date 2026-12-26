import { output_batch } from "./output_batch";

const batch = output_batch("map_groups");

// Map and Set compare the tags of 8 slots at once, and `remove` pulls entries
// back into a group that was full. A table of 8 slots is walked one by one.

batch.test(
	"keys that share a few hashes fill, spill over and come back",
	`
// Groups fill up, spill into the next one and wrap past the end of the table.
struct Weak: Hashable, Equatable {
	var int id
	var int home

	func hash = (self, out uint) {
		return self.home as uint
	}
}

func check = (int size: size > 0, int hashes: hashes > 0, int seed, out int) {
	var model = Array<int>.with(-1, size)
	var weak = Map<Weak, string>()
	var weak_set = Set<Weak>()
	var text = Map<string, string>()
	var state = seed
	var bad = 0
	for step of 0..6000 {
		state = (state * 1103515245 + 12345) & 2147483647
		const key = (state >> 8) % size
		if key >= 0 && key < model.length {
			if (state >> 20) & 7 < 5 {
				weak.set(Weak(key, key % hashes), "value \\{step}")
				weak_set.add(Weak(key, key % hashes))
				text.set("key \\{key}", "value \\{step}")
				model.set(key, step)
			} else {
				weak.remove(Weak(key, key % hashes))
				weak_set.remove(Weak(key, key % hashes))
				text.remove("key \\{key}")
				model.set(key, -1)
			}
		}
		const other = (step * 31 + key) % size
		if other >= 0 && other < model.length {
			const want = model.at(other)
			var expected = "none"
			if want >= 0 {
				expected = "value \\{want}"
			}
			if weak.get_or(Weak(other, other % hashes), "none") != expected { bad += 1 }
			if text.get_or("key \\{other}", "none") != expected { bad += 1 }
			if weak.has(Weak(other, other % hashes)) != (want >= 0) { bad += 1 }
			if weak_set.has(Weak(other, other % hashes)) != (want >= 0) { bad += 1 }
		}
	}
	var live = 0
	for at of 0..size {
		if at < model.length && model.at(at) >= 0 {
			live += 1
			if !weak.has(Weak(at, at % hashes)) { bad += 1 }
		}
	}
	var walked = 0
	for [key, value] of weak {
		walked += 1
		if key.id < 0 || value.length == 0 { bad += 1 }
	}
	if live != weak.length || live != weak_set.length || live != text.length { bad += 1 }
	if walked != live { bad += 1 }
	return bad
}
Console.write("\\{check(6, 1, 5)} \\{check(6, 4, 6)} \\{check(12, 1, 7)} \\{check(60, 1, 8)} \\{check(60, 2, 9)} \\{check(97, 5, 10)} \\{check(400, 90, 11)}")
`,
	"map_groups_weak",
	"0 0 0 0 0 0 0",
);

batch.test(
	"a map emptied and filled again finds only what it holds",
	`
var map = Map<int, int>()
var bad = 0
for round of 0..40 {
	for key of 0..200 {
		map.set(key * 4096 + round, key)
	}
	for key of 0..200 {
		if map.get_or(key * 4096 + round, -1) != key { bad += 1 }
		if map.has(key * 4096 + round + 1) { bad += 1 }
		map.remove(key * 4096 + round)
		if map.has(key * 4096 + round) { bad += 1 }
	}
	if map.length != 0 { bad += 1 }
}
Console.write("\\{bad} \\{map.length}")
`,
	"map_groups_empty_again",
	"0 0",
);

// A map's keys, values and tags share one block, which growing moves as raw bytes.

batch.test(
	"values that own memory outlive the table growing, and go when removed",
	`
import System

trait Shape {
	func area = (self, out int)
}
mv struct Square: Shape {
	mv string name
	var int side

	func area = (self, out int) {
		return self.side * self.side
	}
}
mv struct Handle {
	mv string name
	var int id

	func #destroy = (self) {
		Console.write("~\\{self.id} ")
	}
}

func text = (string kind, int i, out string) {
	return "\\{kind} number \\{i}, long enough to be on the heap"
}

pub func main = (Init init) {
	var total = 0
	for n of 0..30 {
		var shapes = Map<string, Shape>()
		var boxes = Map<int, Box<Square>>()
		var lists = Map<int, List<string>>()
		for i of 0..n {
			shapes.set(text("shape", i % 11), mv Square(mv text("square", i), i))
			boxes.set(i % 13, mv Box<Square>(mv Square(mv text("boxed", i), i)))
			var list = List<string>()
			list.push(text("item", i))
			lists.set(i % 7, mv list)
			shapes.remove(text("shape", i % 5))
			boxes.remove(i % 3)
			lists.remove(i % 4)
		}
		total += shapes.length * 10000 + boxes.length * 100 + lists.length
	}
	Console.write_line("\\{total}")
	var handles = Map<int, Handle>()
	for i of 1..9 {
		handles.set(i, mv Handle(mv text("handle", i), i))
	}
	Console.write_line("| grown")
	handles.remove(3)
	handles.set(5, mv Handle(mv text("handle", 9), 9))
	Console.write_line("| changed")
}
`,
	"map_owned_values",
	"1662496\n| grown\n~3 ~5 | changed\n~2 ~4 ~7 ~6 ~1 ~9 ~8 ",
	{ raw: true },
);

batch.test(
	"maps and sets inside other containers, copied and moved",
	`
import System

struct Pt: Hashable, Equatable {
	var int x
	var int y

	func hash = (self, out uint) {
		return (self.x * 31 + self.y) as uint
	}
}
mv struct Holder {
	mv names = Map<string, string>()
	mv seen = Set<string>()
}

func make = (int n, mv out Map<string, string>) {
	var m = Map<string, string>()
	for i of 0..n {
		m.set("key number \\{i}", "value number \\{i}")
	}
	return m
}

pub func main = (Init init) {
	var sum = 0
	for n of 0..40 {
		var list = List<Map<string, string>>()
		for i of 0..3 {
			list.push(make(n + i))
		}
		const copied = make(n).copy()
		sum += copied.length
		sum += copied.keys().length + copied.values().length
		var nested = Map<int, Map<string, string>>()
		for i of 0..n {
			nested.set(i, make(i % 9))
		}
		nested.remove(2)
		sum += nested.length
		var h = Holder()
		for i of 0..n {
			h.names.set("name \\{i % 13} long enough", "x \\{i} long enough to be on the heap")
			h.seen.add("seen \\{i % 17} long enough to be on the heap")
			h.names.remove("name \\{i % 5} long enough")
		}
		const seen2 = h.seen.copy()
		sum += h.names.length + seen2.length + h.seen.to_list().length
		var pts = Map<Pt, string>()
		for i of 0..n {
			pts.set(Pt(x = i % 7, y = i), "point \\{i} long enough to be on the heap")
		}
		pts.remove(Pt(x = 1, y = 1))
		sum += pts.length
		var small = Map<uint8, bool>()
		for i of 0..n {
			small.set(i as uint8, i % 2 == 0)
		}
		sum += small.length
		var moved = mv nested
		sum += moved.length
	}
	Console.write_line("\\{sum}")
}
`,
	"map_nested_copies",
	"6676\n",
	{ raw: true },
);
