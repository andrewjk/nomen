import { describe } from "vite-plus/test";

import { output_batch } from "./output_batch";

// A StableList's first chunk isn't cleared when its elements own nothing
// (Buffer.alloc_unset): every slot is written before `length` covers it. The
// programs dirty the heap with slabs of the same sizes first, so a slot read
// before its write, or a field its constructor skipped, shows junk.

describe("StableList first chunk", () => {
	const batch = output_batch("stable_list_unset_slots");

	batch.test(
		"plain elements over a dirty heap",
		`
struct Cell {
	var int id
	var small = false
	var int16 tag = 0 as int16
	var weight = 0.0
	var next = -1
}

func dirty = (int rounds) {
	for r of 0..rounds {
		var junk = List<int>()
		for i of 0..1280 {
			junk.push(-6148914691236517206)
		}
		var cells = StableList<Cell>()
		for i of 0..256 {
			cells.push([ ..Cell(-7), small = true, tag = 99 as int16, weight = 7.5, next = 12345 ])
		}
	}
}

dirty(20)
var cells = StableList<Cell>()
for i of 0..300 {
	cells.push(Cell(i))
}
var ids = 0
var odd = 0
for i of 0..cells.length {
	ref Cell c = cells.at(i)
	ids += c.id
	if c.small || c.tag != 0 as int16 || c.weight != 0.0 || c.next != -1 {
		odd += 1
	}
}
Console.write_line("\\{cells.length} \\{ids} \\{odd}")
if cells.length > 1 {
	cells.truncate(1)
}
cells.push(Cell(41))
Console.write_line("\\{cells.length} \\{cells.at_or_panic(1).id} \\{cells.at_or_panic(1).next}")

dirty(20)
var bytes = StableList<uint8>()
for i of 0..10 {
	bytes.push(i as uint8)
}
var sum = 0
for i of 0..bytes.length {
	sum += bytes.at(i) as int
}
Console.write_line("\\{bytes.length} \\{sum}")

// Elements that own something still start from cleared slots.
var names = StableList<string>()
names.push("a")
names.push("b")
names.set(1, "c")
Console.write_line("\\{names.length} \\{names.at_or_panic(0)}\\{names.at_or_panic(1)}")
`,
		"stable_list_unset_plain",
		"300 44850 0\n2 41 -1\n10 45\n2 ac\n",
	);

	batch.test(
		"a JSON tree over a dirty heap",
		`
for r of 0..20 {
	var junk = List<int>()
	for i of 0..2560 {
		junk.push(-6148914691236517206)
	}
}
var tree = JsonTree()
const text = "{\\"a\\": [1, -2, 2.5, 1e30, 123456789012345678901234567890], \\"b\\": {\\"c\\": null, \\"d\\": true, \\"e\\": false}, \\"f\\": \\"x\\\\ny\\", \\"g\\": []}"
for r of 0..2 {
	const root = Json.parse(text, ref tree)
	Console.write_line(Json.stringify(ref tree, root))
	const list = tree.get_member(root, "a")
	const first = tree.get_child(list)
	Console.write_line("\\{tree.get_int(first)} \\{tree.get_text(first)} \\{tree.get_val(first)} \\{tree.get_next(list)}")
}
const extra = tree.alloc_node()
Console.write_line("\\{tree.get_kind(extra)} \\{tree.get_child(extra)} \\{tree.get_next(extra)} \\{tree.get_val(extra)} \\{tree.is_integer(extra)}")
`,
		"stable_list_unset_json",
		'{"a":[1,-2,2.5,1e+30,123456789012345678901234567890],"b":{"c":null,"d":true,"e":false},"f":"x\\ny","g":[]}\n1 1 -1 -1\n{"a":[1,-2,2.5,1e+30,123456789012345678901234567890],"b":{"c":null,"d":true,"e":false},"f":"x\\ny","g":[]}\n1 1 -1 -1\n0 -1 -1 -1 false\n',
	);
});
