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
