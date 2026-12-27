import { test } from "vite-plus/test";

import build_and_check_output from "./build_and_check_output";

// A StableList's chunks double (4, 4, 8, 16, …), and an element's chunk comes
// from its index's highest set bit. Every length on either side of a chunk
// edge is filled, borrowed from, overwritten, copied and truncated here. The
// build runs under audit, so a chunk or element left behind shows as a leak.
const PROGRAM = `
import System

mv struct Named {
	mv string name
	var int id
}

func ints = (int count, out int) {
	var list = StableList<int>()
	for i of 0..count {
		list.push(i * 3)
	}
	var wrong = 0
	for i of 0..list.length {
		if list.at(i) != i * 3 { wrong += 1 }
		list.set_or_panic(i, i)
	}
	const twin = list.copy()
	list.truncate(list.length / 2)
	while list.length < count {
		list.push(list.length)
	}
	for i of 0..list.length {
		if list.at(i) != i { wrong += 1 }
	}
	for i of 0..twin.length {
		if twin.at(i) != i { wrong += 1 }
	}
	if twin.length != count || list.length != count { wrong += 1 }
	return wrong
}

func names = (int count, out int) {
	var list = StableList<Named>()
	list.push(mv Named("the first one of them all", 0))
	ref first = list.at(0)
	for i of 1..count {
		list.push(mv Named("number \\{i} of the list", i))
	}
	// The borrow outlives every chunk added since.
	first.id = 7
	var wrong = 0
	if list.at_or_panic(0).id != 7 { wrong += 1 }
	for i of 1..list.length {
		if list.at(i).name != "number \\{i} of the list" { wrong += 1 }
	}
	const twin = list.copy()
	for i of 1..list.length {
		list.set_or_panic(i, mv Named("replaced \\{i}", i))
	}
	list.truncate(list.length / 2)
	for i of 1..list.length {
		if list.at(i).name != "replaced \\{i}" { wrong += 1 }
	}
	for i of 1..twin.length {
		if twin.at(i).id != i || twin.at(i).name.length < 17 { wrong += 1 }
	}
	return wrong
}

pub func main = (Init init) {
	var wrong = 0
	for count of [1, 2, 3, 4, 5, 7, 8, 9, 15, 16, 17, 31, 32, 33, 64, 65, 600] {
		wrong += ints(count) + names(count)
	}
	Console.write_line("wrong \\{wrong}")
}
`;

test("stable list chunks hold every element at their edges", async () => {
	await build_and_check_output(PROGRAM, "stable_list_chunks", "wrong 0\n", true);
});
