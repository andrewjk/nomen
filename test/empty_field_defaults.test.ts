import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// An empty collection as a field's default is built in the field itself, and an
// empty buffer's destroy is skipped. Structs holding them are made, filled,
// nested, left empty and grown here. The build runs under audit, so anything
// left behind shows as a leak.
const PROGRAM = `
import System

// Fields whose defaults are empty collections, built in place in the struct.
mv struct Shelf {
	mv List<string> names = List<string>()
	mv Map<string, int> counts = Map<string, int>()
	mv Set<int> ids = Set<int>()
	var int size = 3
	pub func put = (ref self, string name, int id) {
		self.names.push(name.copy())
		self.counts.set(name.copy(), id)
		self.ids.add(id)
	}
}

mv struct Room {
	mv Shelf shelf = Shelf()
	mv List<int> marks = List<int>()
	var int number
	func #init = (ref self, int number) {
		self.number = number
		self.marks.push(number)
	}
}

func fill = (int count, out int) {
	var shelf = Shelf()
	for i of 0..count {
		shelf.put("item \\{i}", i)
	}
	var wrong = 0
	for i of 0..count {
		if shelf.counts.get_or("item \\{i}", -1) != i { wrong += 1 }
		if !shelf.ids.has(i) { wrong += 1 }
	}
	if shelf.names.length != count || shelf.size != 3 { wrong += 1 }
	return wrong
}

func grow = (int count, out int) {
	var words = Map<int, string>()
	var small = Set<string>()
	for i of 0..count {
		words.set(i, "word \\{i}")
		small.add("s \\{i % 40}")
	}
	var wrong = 0
	for i of 0..count {
		if words.get_or(i, "") != "word \\{i}" { wrong += 1 }
	}
	for i of 0..(count / 2) {
		words.remove(i)
	}
	if words.length != count - count / 2 { wrong += 1 }
	return wrong
}

pub func main = () {
	const empty = Shelf()
	var room = Room(7)
	const spare = Room(8)
	room.shelf.put("lamp", 1)
	var wrong = fill(0) + fill(1) + fill(7) + fill(200)
	wrong += grow(0) + grow(6) + grow(7) + grow(300)
	Console.write_line("\\{wrong} \\{empty.names.length} \\{empty.size} \\{room.marks.length} \\{room.shelf.counts.length} \\{spare.number}")
}
`;

test("empty collections as field defaults", async () => {
	await build_and_check_output(PROGRAM, "empty_field_defaults", "0 0 3 1 1 8\n", true);
});
